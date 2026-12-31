"""Application-owned persistent DAG around official DeerFlow reasoning agents.

Read-only branches run concurrently. Clarification, evidence supervision and the
transactional resume write form a strict dependency chain; model output cannot
call write tools directly.
"""
import asyncio
import copy
import hashlib
import json
import logging
import re
from contextlib import asynccontextmanager
from datetime import datetime, timezone
from sqlalchemy import text
from services.career_store import CareerStore
from services import career_context, career_deerflow, career_github
from services.career_review import (validated_facts, apply_rewrites, review_packet,
                                    editable_lines, editable_sources, anchored_proposal, preserve_quoted_teamwork,
                                    collaborative_projects, scope_team_results)

_log = logging.getLogger(__name__)
_tasks = {}
_capacity = asyncio.Semaphore(3)


def _owner_id(owner):
    return int(owner.split(':')[1])


def _quoted_items(items, *, source=None, files=None):
    """Keep only optional model suggestions traceable to the supplied text."""
    if not isinstance(items, list):
        return []
    kept = []
    for item in items:
        if not isinstance(item, dict):
            continue
        quote = item.get('quote')
        if files is not None:
            key = item.get('source_id')
            if not isinstance(key, str) or key not in files:
                continue
            source = files[key]['text']
        if isinstance(quote, str) and quote.strip() and quote in (source or ''):
            kept.append(item)
    return kept


def safe_questions(values):
    result=[]
    for i,value in enumerate(values[:5] if isinstance(values,list) else []):
        question=value.get('question') if isinstance(value,dict) else value
        if isinstance(question,str) and question.strip():
            question = re.sub(r'[(（【\[]?\s*\bmarket:\d+\b\s*[)）】\]]?', '', question).strip()
            if question:
                result.append({'id':str(i),'question':question[:500]})
    return result


def _profile_questions(values, draft):
    """Only missing optional logistics can be omitted. Always keep factual disputes."""
    contents = json.dumps(draft, ensure_ascii=False)
    result = []
    for entry in safe_questions(values):
        question = entry['question']
        if not re.search(r'冲突|矛盾|有误|不符|不一致|存疑|经历|项目|职责|贡献|业绩|技能|在职|毕业', question):
            if re.search(r'仍在招|岗位.{0,6}(?:在招|在聘|是否有效)|招聘状态|招募状态', question):
                continue
            schedule = r'每周.{0,6}(?:实习|出勤|到岗)|可实习|最快到岗|可到岗|到岗时间'
            if re.search(schedule, question) and not re.search(schedule, contents):
                continue
        result.append(entry)
    return result


def _review_questions(values, projects):
    """Keep substantive feedback. Presentation-only objections still block auto-save."""
    result = []
    for item in safe_questions(values):
        text = item['question']
        if (re.search(r'技能(?:分类名|分组名称|分组名|分类标题)|系统整理用', text)
                and re.search(r'归类|保留|分类|分组', text)
                and not re.search(r'熟练|掌握|使用|实际|经历|程度|冲突|年限|缺少|项目|能力|证据', text)):
            continue
        names = [p['name'] for p in projects if p.get('name') and p['name'] in text]
        if len(names) == 1 and len(text) > 48 and re.search(r'队友|个人分工|共同完成|本人负责|个人贡献|独立完成', text):
            what = '成果归属' if re.search(r'指标|成果|优化|提升|降至|降到|降低|业绩|提速', text) else '个人分工'
            item['summary'] = f"{names[0]} · {what}"
        result.append(item)
    return result


_CONTINUE = re.compile(r'(?:^|[，,。；;\s])(?:请)?继续(?:帮我)?(?:制作|生成|做|写)(?:这份|一份)?简历$')


def _history(messages):
    """A follow-up needs the question shown on the card, not only its heading."""
    history = []
    for message in messages[-10:]:
        row = {'role': message['role'], 'content': message['content'][:2000]}
        if message['role'] == 'assistant':
            questions = [q['question'] for event in (message.get('metadata') or {}).get('events', [])
                         if event.get('event') == 'questions' for q in safe_questions(event.get('questions'))]
            if questions:
                row['questions'] = questions[:5]
        history.append(row)
    return history


# Qualifiers about missing facts or where to save the draft are not questions.
# Match the request itself, keeping the complete input for evidence extraction.
_DRAFT_WITH_DETAILS = re.compile(
    r'(?:^|[，,。；;\n])[^\S\n]*(?:请|帮我|给我|为我|替我)'
    r'(?:据此|(?:按|根据)(?:我提供的|这些|以上|上述|我的)(?:资料|材料|信息|经历))?'
    r'(?:帮我|为我|给我|替我)?(?:直接|重新)?(?:做|写|生成|制作|定制|创建|撰写)'
    r'(?:一份|一版)?(?:中文|英文)?简历(?:并保存到简历中心)?'
    r'(?:[，,。；;]\s*(?:请)?(?:'
    r'(?:其他|缺失|未提供的|不确定的)(?:信息|内容|部分)留空|'
    r'(?:不要|别)(?:编造|虚构|添加不存在的)(?:经历|内容|数据|数字|项目)(?:[或和](?:数字|数据|经历))?))?$'
)


def _action(message, metadata, request):
    """Only direct, unambiguous user actions authorize writing. The planner cannot."""
    text = message.strip().rstrip('。！! ')
    cancel = bool(re.search(r'(?:取消|停止|不用|不要|别|不想|先不).{0,16}简历', text)
                  or (metadata.get('resume_pending') and text in ('取消', '算了', '不用了', '先不做了')))
    pending = metadata.get('resume_pending')
    resume = bool(pending and (text in ('继续', '继续制作', '继续做简历', '确认继续') or _CONTINUE.fullmatch(text)))
    with_details = bool(pending and _CONTINUE.search(text))
    explicit = text == '请针对这个岗位制作简历' or bool(re.search(
        r'(?:^|帮我|替我|为我|给我|我要|我想|请|[，,。 ])(?:来|重新|直接|先|再)?'
        r'(?:做|写|生成|制作|定制|创建|完善|优化|撰写)(?!过|好|了|的|得|完|法|时|出错)[^，。？!?！]{0,28}简历(?:吧|一下|一份|谢谢)?$', text))
    asking = bool(re.search(
        r'[?？]|怎么|如何|能否|可不可以|能不能|为什么|是否|吗$|么$|教程|建议|方法|教我|学习|想了解|说明|讨论|解释|示例|我不|暂缓', text))
    blocked = re.search(
        r'(?:如果|假如|假设|比如|举例)(?:我|用户)?(?:说|输入|提出)?[：:，, ]*(?:请|帮我|给我|为我|替我)|'
        r'等我确认|确认后再|(?:不要|别|不用|禁止|不|勿)(?:直接|自动|立即|现在)?保存', text)
    making = not (cancel or asking or blocked) and bool(
        explicit or resume or with_details or _DRAFT_WITH_DETAILS.search(text))
    plain = not (request.get('attachment_ids') or request.get('github_url'))
    # Button labels from both the web app and the companion chat. Arbitrary
    # messages still go through the evidence-aware planner.
    lookup = plain and (text == '帮我找适合我的真实岗位' or bool(request.get('job_query')))
    direct = plain and (lookup or resume or text in (
        '根据目标岗位帮我制作一份简历', '请针对这个岗位制作简历', '帮我做一份简历'))
    return making and not lookup, cancel, lookup, direct


def _search_term(value):
    # This field also pre-fills the draft link. Never substitute a chat message.
    if not isinstance(value, str):
        return ''
    term = value.strip()
    if len(term) > 80 or re.search(r'[\r\n@：:，。；！？!?]|(?:\d[ -]?){7}|(?:制作|生成|写).{0,8}简历', term):
        return ''
    return term


def _draft_target(message):
    """Only a role followed by a draft command can skip reading personal evidence."""
    text = message.strip().rstrip('。！! ')
    match = re.match(
        r'(?:我(?:这次)?(?:想要?|准备|打算|希望|要)(?:应聘|申请|投递)|'
        r'(?:我的)?(?:目标岗位|目标职位|求职意向)\s*(?:是|为|[:：]))'
        r'([^，,。；;\n]+)(?=[，,。；;\n])', text)
    if not match:
        return None, False
    term = _search_term(match[1])
    return term, bool(term and _DRAFT_WITH_DETAILS.fullmatch(text, match.end()))


class _StoppedByUser(Exception):
    pass


async def execute_run(owner, run_id, store=None):
    store=store or CareerStore()
    if not await asyncio.to_thread(store.claim_run, owner, run_id): return
    run=await asyncio.to_thread(store.get_run, owner, run_id)
    if not await asyncio.to_thread(store.acquire_thread_run, owner, run['thread_id'],run_id):
        await asyncio.to_thread(store.update_run,owner,run_id,'failed',{'events':[{'event':'error','message':'此对话已有任务处理中，请等待完成后继续。'}]})
        return
    request=run['payload'].get('request',{})
    fingerprint=run['payload'].get('fingerprint')
    identity=career_deerflow.current_actor.set(owner)
    events=[]
    making = False
    target = None

    async def emit(event, **fields):
        events.append({'event':event,**fields})
        state = 'reviewing' if fields.get('can_stop') else 'running'
        await asyncio.to_thread(store.update_run,owner,run_id,state,{'request':request,'events':events,'fingerprint':fingerprint})

    @asynccontextmanager
    async def reasoning(label, job_title=None):
        # A worker already talking to the provider can finish, but cannot
        # start another stage or save after the user's cancellation won the row.
        await emit('status', message=label, can_stop=True, job_title=job_title)
        try:
            yield
        finally:
            if not await asyncio.to_thread(store.claim_run, owner, run_id, 'reviewing'):
                raise _StoppedByUser() from None

    async def finish(status, answer=None):
        final_events = [*events, {'event':'answer','answer':answer}] if answer else events
        payload = {'request':request, 'events':final_events, 'fingerprint':fingerprint}
        await asyncio.to_thread(store.finish_run, owner, run_id, status, payload, answer)

    try:
        async with _capacity:
            thread=await asyncio.to_thread(store.get_thread,owner,run['thread_id'])
            metadata=thread.get('metadata') or {}
            message=request['message']
            messages=await asyncio.to_thread(store.messages,owner,run['thread_id'])
            previous=next((m for m in messages if m['role']=='user' and m.get('metadata',{}).get('run_id')==run_id),None)
            if previous is None:
                previous=await asyncio.to_thread(store.append_message,owner,run['thread_id'],'user',message,{'run_id':run_id})
                if messages and messages[-1]['role'] == 'user' and messages[-1]['content'] == message:
                    messages = await asyncio.to_thread(store.messages, owner, run['thread_id'])
                    previous = next((m for m in messages if m['id'] == previous['id']), previous)
                else:
                    messages.append(previous)
            if re.fullmatch(r'(你好|您好|嗨|谢谢|感谢|再见|拜拜)[！!。.\s]*',message):
                await finish('completed','你好，我是小星。你可以和我聊求职方向、查找真实岗位，或为选定岗位制作简历。' if not re.search('谢谢|感谢|再见|拜拜',message) else '不客气，有需要再来找我。')
                return
            making, cancel, lookup, direct = _action(message, metadata, request)
            selected = request.get('source_job_key')
            stated, role_only = _draft_target(message) if making and not selected else (None, False)
            switching = lookup or stated is not None
            # A failed lookup must never let "继续" write a CV for the old selection.
            if cancel or (switching and any(metadata.get(k) for k in ('job_key', 'job_snapshot', 'resume_pending'))):
                metadata['resume_pending'] = False
                metadata.pop('job_snapshot', None)
                metadata.pop('job_key', None)
                await asyncio.to_thread(store.update_thread, owner, run['thread_id'], metadata)
            if cancel:
                await finish('completed', '已取消这次制作。已有简历不会改变。')
                return
            if role_only and not (request.get('attachment_ids') or request.get('github_url')):
                direct = True
            await emit('status', message='正在读取你的求职方向和已有经历…' if direct else '正在查找相关岗位和个人资料…')

            async def graph_branch():
                try:
                    return await asyncio.wait_for(asyncio.to_thread(career_context.retrieve_graph,message),4)
                except Exception:
                    return []

            # Two independent evidence readers overlap; no write nodes here.
            stage = metadata.get('memory_enabled', True) and (not direct or bool(making and (request.get('source_job_key') or metadata.get('job_key'))))
            profile_task = asyncio.to_thread(career_context.load_profile, _owner_id(owner), store, stage)
            resuming = making and metadata.get('resume_pending') and metadata.get('job_snapshot')
            if direct or resuming:
                context, graph = await profile_task, []
            else:
                context, graph = await asyncio.gather(profile_task, graph_branch())
            if request.get('attachment_ids'):
                from services import chat_materials
                # Reuse existing account-scoped, expiring uploads. Uploaded material
                # may inform an answer but cannot become confirmed resume facts.
                try:
                    materials = await asyncio.to_thread(chat_materials.load_materials, owner, request['attachment_ids'])
                except chat_materials.MaterialError:
                    events.append({'event': 'error', 'reason': 'attachment',
                                   'message': '资料已失效或无法读取，请重新添加后发送。'})
                    await finish('failed')
                    return
                try:
                    content = await asyncio.to_thread(chat_materials.material_context, materials, message)
                except chat_materials.MaterialError:
                    events.append({'event': 'error', 'reason': 'image',
                                   'message': '未能读取图片，请改用文字或文档后再发送。'})
                    await finish('failed')
                    return
                for index,item in enumerate(content):
                    context['evidence'].append({'id':f'chat-material:{index}','type':'user_material',
                        'text':json.dumps(item,ensure_ascii=False),'requires_confirmation':True})
            active_facts=[{'id':f['id'],'kind':f['kind'],'key':f['fact_key'],'value':f['value']}
                          for f in context['facts'] if f.get('confirmed') and f.get('status')=='active'][:60]
            history = _history(messages)
            if direct:
                direction = (request.get('job_query') or context['profile']['basic'].get('targetPosition') or '').strip()
                plan = {'intent': 'recommend_jobs' if lookup else 'create_resume', 'query': direction}
            else:
                async with reasoning('正在结合岗位资料整理回答…', resuming.get('title') if resuming else None):
                    plan = await career_deerflow.plan_turn(message, {'history': history, 'memory': active_facts,
                        'profile': review_packet({}, career_context.private_rag(context['evidence'], message), {}, None)['evidence'],
                        'graph_context': graph, 'selected_job_key': metadata.get('job_key')})
            candidates=[]
            if metadata.get('memory_enabled',True):
                for fact in validated_facts(plan.get('facts'),message):
                    saved=await asyncio.to_thread(store.upsert_fact,owner,fact['kind'],fact['key'],fact['value'],
                        {'type':'user_message','thread_id':run['thread_id'],'message_id':previous.get('source_message_id', previous['id'])},
                        {'quote':fact['quote']},False)
                    candidates.append(saved)
                if candidates:
                    await emit('memory_candidates', facts=candidates)
            intent='create_resume' if making else plan.get('intent','chat')
            # A model-only request cannot authorize a resume write.
            if intent=='create_resume' and not making: intent='chat'
            target = metadata.get('job_snapshot')
            if selected or (making and target):
                # A previous question can be answered days later. Re-read the
                # posting before using a saved selection to tailor a new CV.
                try:
                    fresh = await asyncio.to_thread(career_context.get_target, selected or target.get('job_key'))
                except ValueError:
                    fresh = None
                fields = {'title': '岗位名称', 'company': '招聘企业', 'location': '工作地点', 'salary': '薪资',
                          'skills': '技能要求', 'description': '岗位描述', 'experience': '经验要求', 'education': '学历要求'}
                changed = []
                if fresh and not selected:
                    changed = [label for field, label in fields.items() if fresh.get(field) != target.get(field)]
                if not fresh or changed:
                    metadata.pop('job_snapshot', None)
                    metadata.pop('job_key', None)
                    metadata['resume_pending'] = False
                    await asyncio.to_thread(store.update_thread, owner, run['thread_id'], metadata)
                    cards = [{k: v for k, v in fresh.items() if k != 'description'}] if fresh else []
                    await emit('jobs', jobs=cards, query='', making=making, by_skills=False, changed=changed)
                    await finish('needs_input', '岗位信息有更新，请核对后重新选择。' if fresh else
                                 '这条招聘信息已无法使用，请重新搜索岗位。已有简历不会改变。')
                    return
                target = fresh
                metadata['job_key'] = fresh['job_key']
                metadata['job_snapshot'] = fresh
            if intent=='recommend_jobs' or (making and not target):
                direction = stated if stated is not None else plan.get('query')
                query = _search_term(direction)
                missing_query = not query and (not direct or bool(direction))
                jobs = [] if missing_query else await asyncio.to_thread(career_context.retrieve_jobs, query, context)
                fallback = False
                if not jobs and direct and stated is None and not request.get('job_query') and query and context['profile'].get('skills'):
                    jobs = await asyncio.to_thread(career_context.retrieve_jobs, '', context)
                    fallback = bool(jobs)
                await emit('jobs', jobs=jobs, query=query, making=making, by_skills=fallback)
                # A planner can also initiate a search after reading the message.
                metadata.pop('job_key', None)
                metadata.pop('job_snapshot', None)
                metadata['resume_pending'] = making
                await asyncio.to_thread(store.update_thread, owner, run['thread_id'], metadata)
                if missing_query:
                    answer = '请在搜索框填入目标岗位，也可以加上城市，例如“郑州 Python 后端”。'
                elif jobs:
                    answer = ('暂时没有同名岗位，以下按你的技能推荐。' if fallback else '')
                    answer += '选好岗位后，可以让 AI 帮你定制简历，或直接用已有资料起草。' if making else '这些岗位与你的求职方向或技能相关。'
                elif query or context['profile'].get('skills'):
                    _, city = career_context.job_query_parts(query, context['profile'])
                    answer = f'暂时没有找到{city}符合条件的岗位。可以换个关键词，也可以先按已有资料起草。'
                else:
                    answer = '先告诉我想投什么岗位，例如“前端开发”。有个人资料后，我还能按你的技能推荐。'
                await finish('needs_input' if making or not jobs else 'completed', answer)
                return
            # A factual response to a pending question can be confirmed in place.
            # It does not authorize writing a draft without an explicit action.
            if (not making and candidates and metadata.get('resume_pending') and target
                    and len(history) > 1 and history[-2].get('questions')
                    and not re.search(r'[?？]|怎么|如何|能否|是否|吗[。！! ]*$', message)):
                await emit('questions', questions=[], confirm_memory=True, job_title=target['title'])
                await finish('needs_input', '已收到补充，核对后可以接着制作这份简历。')
                return
            if intent!='create_resume':
                # Evidence reviewer also guards free-form personalized/GraphRAG answers.
                answer=str(plan.get('answer') or '你想先了解哪些岗位，还是为一个目标岗位准备简历？')[:6000]
                async with reasoning('正在核对回答和资料…'):
                    check=await career_deerflow.supervise({'answer':answer,'evidence':review_packet({},context['evidence'],{},target)['evidence'],
                        'graph_context':graph,'current_user_message':message,'target_job':target})
                if check.get('approved') is not True or check.get('issues') or check.get('questions'):
                    questions=safe_questions(check.get('questions'))
                    if questions: await emit('questions',questions=questions)
                    answer='为了避免把不确定的信息当成事实，我还需要你补充确认。' if questions else '目前的资料不足以支持这个结论。你可以补充目标岗位或相关经历，我再为你核对。'
                await asyncio.to_thread(store.update_thread,owner,run['thread_id'],metadata)
                await finish('completed',answer)
                return

            metadata['resume_pending']=True
            await asyncio.to_thread(store.update_thread,owner,run['thread_id'],metadata)
            # Missing/conflicting facts are a real gate, never "best guesses".
            current_facts=await asyncio.to_thread(store.list_facts,owner)
            issues=[f for f in current_facts if f.get('status')=='conflict']
            profile=context['profile']
            required=[]
            if issues: required.append('你的资料中存在不同说法，请在“个人记忆”中确认需要使用的内容。')
            if not profile['basic'].get('fullName'): required.append('这份简历使用什么姓名？请先在个人中心填写。')
            if not (profile.get('skills') or profile.get('projects') or profile.get('work')):
                required.append('请先在个人中心补充技能或项目经历，或在个人记忆中确认你已经讲过的经历。')
            pending=[f for f in current_facts if f['status']=='candidate' and f['kind'] in ('project','work','education')]
            if pending:
                required.append('已整理出你描述或上传的经历，请在个人记忆中核对后确认；不属于自己的经历请删除。')
            github_url=request.get('github_url')
            if not github_url:
                match=re.search(r'https://github\.com/[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+',message)
                github_url=match.group(0) if match else None
            if github_url:
                await emit('status',message='正在读取 GitHub 项目证据，未执行仓库代码…')
                try:
                    github=await career_github.inspect_repository(github_url)
                    async with reasoning('正在核对项目资料…', target['title']):
                        analysis=await career_deerflow.analyze_repository({'repository':github,'current_user_message':message})
                    files={item['id']:item for item in github['evidence']}
                    findings = _quoted_items(analysis.get('findings'), files=files)[:8]
                    github['findings']=findings
                    # Store repository evidence as candidate, never turn it into user skills.
                    fact=await asyncio.to_thread(store.upsert_fact,owner,'project','github:'+github['repository'],
                        {'name':github['repository'],'url':github_url,'description':'','technologies':[],'highlights':[]},
                        {'type':'github','repository':github['repository'],'commit':github['commit']}, github,False)
                    await emit('memory_candidates',facts=[fact])
                    required.append('已读取仓库。请在个人记忆中补充并确认你本人负责的模块和成果；仅有仓库代码不能证明个人贡献。')
                    if findings:
                        await emit('repository_evidence',repository=github['repository'],findings=[
                            {**item,'url':files[item['source_id']]['url'],'path':files[item['source_id']]['path']} for item in findings])
                except ValueError as exc:
                    required.append(str(exc))
            if required:
                await emit('questions', questions=safe_questions(required), job_title=target['title'],
                           confirm_memory=bool(pending or issues))
                await finish('needs_input', '已保留目标岗位。核对后可以继续制作。')
                return
            # Start from the sections the user will actually see. A listing's
            # internal ID and recruitment status belong to search, not to the CV.
            from services.resume_gen import build_resume_from_profile, prioritize_projects
            base = build_resume_from_profile(profile, {'job_title': target['title'], 'skills': [],
                'years_of_experience': profile['basic'].get('years'), 'language':'zh'}, polish=False)['data']['resume']
            projects = base['projects']['items']
            matches = prioritize_projects(projects, target['title'], target.get('skills'))
            base['summary'] = {'text': profile['basic'].get('bio') or ''}
            job = {k: target[k] for k in ('title', 'description', 'skills') if k in target}
            # The first factual review must already see the confirmed attribution.
            # Keep this tested draft intact in case the writer proposes an unsafe edit.
            original, origins, _ = apply_rewrites(base, {'rewrites': []}, context['evidence'])
            scope_team_results(original, origins, context['evidence'])
            packet = review_packet(original, context['evidence'], {}, job)
            async with reasoning(f"正在对照「{target['title']}」提取相关经历…", target['title']):
                personal_analysis, job_analysis = await career_deerflow.analyze_for_resume(
                    {'evidence': packet['evidence'], 'draft': packet['draft'],
                     'recent_user_messages': [m['content'] for m in messages[-8:] if m['role'] == 'user']},
                    {'target_job': job})
            job_analysis['requirements'] = _quoted_items(job_analysis.get('requirements'),
                                                         source=target.get('description'))
            analysis_questions = _profile_questions(personal_analysis.get('questions'), packet['draft'])
            locked, unresolved = preserve_quoted_teamwork(analysis_questions, projects, context['evidence'])
            if unresolved:
                await emit('questions', questions=unresolved, job_title=target['title'])
                await finish('needs_input','请补充下面的信息，或先用现有资料起草。')
                return
            locked.update(collaborative_projects(projects, context['evidence']))
            lines = editable_lines(packet['draft'])
            if locked:
                frozen = tuple(f'projects.items.{index}.' for index in locked)
                lines = {path: text for path, text in lines.items() if not path.startswith(frozen)}
                personal_analysis = {'preserve_original': [projects[index]['name'] for index in sorted(locked)]}
            sources = editable_sources(lines, context['evidence'])
            proposal = {'rewrites': []}
            if sources:
                async with reasoning('正在整理项目、职责和成果…', target['title']):
                    proposal = await career_deerflow.compose_resume({
                        'editable_lines': {key: lines[key] for key in sources},
                        'source_ids_by_line': sources, 'target_job': job,
                        'job_analysis': job_analysis, 'personal_analysis': personal_analysis,
                    })
            questions=safe_questions(proposal.get('questions'))
            if questions:
                await emit('questions', questions=questions, job_title=target['title'])
                await finish('needs_input','请补充下面的信息，或先用现有资料起草。')
                return
            proposal, kept_original = anchored_proposal(base, proposal, locked=locked)
            draft, provenance, guard_issues = original, origins, []
            if proposal['rewrites']:
                candidate, refs, guard_issues = apply_rewrites(base, proposal, context['evidence'])
                if guard_issues:
                    # Fixed validation categories only, without resume content.
                    _log.info('Career resume validation=%s', sorted(set(guard_issues)))
                else:
                    scope_team_results(candidate, refs, context['evidence'])
                    draft, provenance = candidate, refs
            packet = review_packet(draft,context['evidence'],provenance,job)
            if locked:
                packet['verbatim_teamwork'] = [projects[i]['name'] for i in sorted(locked)]
            async with reasoning('正在核对原始经历和数字…', target['title']):
                review = await career_deerflow.supervise(packet)
            if review.get('approved') is not True or review.get('issues') or review.get('questions'):
                questions = _review_questions(review.get('questions'), projects)
                await emit('questions', questions=questions, job_title=target['title'])
                await finish('needs_input', '这次没有自动保存。你可以先用个人资料生成草稿，原有简历会保留。')
                return
            await emit('status',message='正在保存新简历，已有版本不会被覆盖…')
            note = ''
            if matches and projects[0].get('name') and len(projects) > 1:
                note = f"「{projects[0]['name'][:40]}」与岗位要求中的 {'、'.join(matches[:3])} 相关，已排在项目经历首位。"
            changed = sum(bool(item.get('rewritten')) for item in provenance.values())
            if changed:
                note += f'已调整 {changed} 处措辞。'
            if locked:
                note += '协作项目保留了你写的分工。'
            if guard_issues:
                note += '为保留原有事实，已沿用你的原文。'
            elif kept_original and not locked:
                note += '部分建议和原文无法对应，相关段落保留了你的原话。'
            elif not changed and not locked:
                note += '经历保留原文。'
            answer = f'已在简历中心新建「{target["title"]}」简历。{note}请核对经历和联系方式后再导出。'
            await asyncio.to_thread(save_resume, owner, run_id, draft, target, provenance, store, answer=answer)
    except _StoppedByUser:
        return
    except asyncio.CancelledError:
        await finish('failed','本次任务已中断，已有资料和完成的简历仍会保留，请重新发起。')
        raise
    except Exception as exc:
        # Do not expose SDK paths, user materials or credentials to the client or logs.
        _log.warning('Career task failed run=%s type=%s', run_id, type(exc).__name__)
        reason = 'unavailable' if isinstance(exc, career_deerflow.CareerAIUnavailable) else 'interrupted'
        if isinstance(exc, asyncio.TimeoutError):
            reason = 'timeout'
        message = ('本次等待时间过长。' if reason == 'timeout' else '小星暂时没能完成这次请求。')
        if isinstance(exc, ValueError) and request.get('source_job_key') and not target:
            reason, message = 'target', '这条招聘信息已无法读取，请重新选择岗位。'
        elif making:
            message += '你可以重试，或用已有资料制作一份可编辑的简历。'
        else:
            message += '请稍后重试。'
        events.append({'event':'error', 'message':message, 'reason':reason, 'making':making,
                       'job_title':(target or {}).get('title', ''), 'job_key':(target or {}).get('job_key', '')})
        await finish('failed')
    finally:
        await asyncio.to_thread(store.release_thread_run,owner,run['thread_id'],run_id)
        career_deerflow.current_actor.reset(identity)


def save_resume(owner, run_id, sections, job, provenance, store, *, answer=None):
    from database import get_session,Resume,ResumeSection
    session=get_session()
    try:
        # SQL row lock serializes duplicate writers. Binding and resume commit together.
        query='SELECT status,payload FROM career_runs WHERE owner=:owner AND id=:id'
        if session.bind.dialect.name!='sqlite': query+=' FOR UPDATE'
        row=session.execute(text(query),{'owner':owner,'id':run_id}).first()
        if not row: raise ValueError('任务不存在')
        if row[0]=='cancelled':
            raise _StoppedByUser()
        existing=session.execute(text('SELECT resume_id FROM resume_target_bindings WHERE owner=:owner AND run_id=:id'),{'owner':owner,'id':run_id}).first()
        if existing:
            rid=existing[0]
            previous = json.loads(row[1]) if isinstance(row[1], str) else (row[1] or {})
            if previous.get('resume'):
                return previous['resume']
        elif answer and row[0] != 'running':
            raise ValueError('任务状态已改变')
        else:
            store.assert_facts_current(owner,provenance,session)
            resume=Resume(user_id=_owner_id(owner),title=(job.get('company','')+' · '+job['title']+' · 小星定制')[:200],template_key='classic',language='zh')
            session.add(resume);session.flush();rid=resume.id
            from services.resume_gen import SECTION_TITLES
            for i,(kind,content) in enumerate(sections.items()):
                if kind in SECTION_TITLES:
                    session.add(ResumeSection(resume_id=rid,section_type=kind,title=SECTION_TITLES[kind],content=content,sort_order=i,visible=1))
            store.bind_resume(owner,rid,run_id,job,provenance,session=session)
        result={'resume_id':rid,'url':f'#/resume-center?resumeId={rid}','title':job['title']+' · 小星定制'}
        payload=json.loads(row[1]) if isinstance(row[1],str) else (row[1] or {})
        payload['resume']=result
        payload['events']=[*payload.get('events',[]),{'event':'resume_ready',**result}]
        if answer:
            payload['events'].append({'event':'answer', 'answer':answer})
            store.finish_run(owner, run_id, 'completed', payload, answer, session=session)
        else:
            store.update_run(owner, run_id, 'ready', payload, session=session)
        session.commit()
        return result
    except Exception:
        session.rollback();raise
    finally:
        session.close()


def stop_local_waiter(owner, run_id):
    # The database has already committed the cancellation. Drop queued work
    # in this process too. Other processes must still pass the DB claim.
    task = _tasks.get((owner, run_id))
    if task and not task.done():
        task.cancel()


def start_run(owner, run_id):
    key=(owner,run_id)
    if key in _tasks:return
    async def runner():
        try:
            await asyncio.wait_for(execute_run(owner,run_id),240)
        except asyncio.TimeoutError:
            _log.warning('Career task timed out run=%s', run_id)
        finally:
            _tasks.pop(key,None)
    _tasks[key]=asyncio.create_task(runner())
