"""简历解析 — 先提取文本，再用规则+大模型抽取结构化字段

@owner: 佳豪（求职端"我的"）
"""

import re, json, os
import unicodedata
import PyPDF2
from services.evidence_extraction import SkillTerms, header_target, verify_skill_quote
from services.skill_synonyms import SKILL_TRANSLATIONS

# 某些字体将普通汉字映射成同形部首。仅转换这部分，保留原文的公式和单位。
_PDF_RADICALS = {cp: unicodedata.normalize('NFKC', chr(cp)) for cp in range(0x2f00, 0x2fd6)}
_PDF_RADICALS[ord('⻓')] = '长'


def _restore_pdf_links(page, text: str) -> str:
    """PDF 字形间距可能让网址中间多出空格。仅使用与可见文字完全对应的同页链接。"""
    if not re.search(r'https?://', text, re.I):
        return text
    urls = set()
    try:
        annotations = page.get('/Annots') or []
        if hasattr(annotations, 'get_object'):
            annotations = annotations.get_object()
        for ref in annotations:
            link = ref.get_object()
            if link.get('/Subtype') != '/Link':
                continue
            action = link.get('/A') or {}
            if hasattr(action, 'get_object'):
                action = action.get_object()
            url = action.get('/URI')
            if (action.get('/S') == '/URI' and isinstance(url, str)
                    and re.fullmatch(r'https?://[^\s\x00-\x1f]+', url, re.I)):
                urls.add(url)
    except Exception:
        # 损坏或不支持的批注不影响可读的正文。
        return text
    if not urls:
        return text
    lines = text.split('\n')
    for i, line in enumerate(lines):
        joined = re.sub(r'[ \t\u00a0]', '', line)
        if joined in urls:
            lines[i] = joined
    return '\n'.join(lines)


def extract_pdf_text(path: str) -> str:
    """提取 PDF 文本"""
    text = ''
    try:
        with open(path, 'rb') as f:
            reader = PyPDF2.PdfReader(f)
            for page in reader.pages:
                t = page.extract_text()
                if t:
                    text += _restore_pdf_links(page, t.translate(_PDF_RADICALS)) + '\n'
    except Exception:
        # 解析失败返回空串：调用方据此返回「无法提取文本内容」，
        # 不能把错误信息当正文继续抽字段（会生成一份全是垃圾字段的简历）
        return ''
    return text


def _iter_docx_blocks(doc):
    """按文档顺序产出段落与表格

    很多中文简历模板把教育/工作/技能放在表格里，只读 doc.paragraphs 会
    一行都拿不到（实测表格版简历只抽出姓名和求职意向两行）。
    """
    from docx.oxml.ns import qn
    from docx.table import Table
    from docx.text.paragraph import Paragraph

    body = doc.element.body
    for child in body.iterchildren():
        if child.tag == qn('w:p'):
            yield Paragraph(child, doc)
        elif child.tag == qn('w:tbl'):
            yield Table(child, doc)


def extract_docx_text(path: str) -> str:
    """提取 DOCX 文本（段落 + 表格，保持文档顺序）"""
    try:
        from docx import Document
        doc = Document(path)
        lines: list[str] = []
        for block in _iter_docx_blocks(doc):
            if hasattr(block, 'rows'):          # 表格
                from services.resume_text_blocks import is_heading
                for row in block.rows:
                    cells = [c.text.strip().replace('\n', ' ') for c in row.cells if c.text.strip()]
                    if not cells:
                        continue
                    if len(cells) > 1 and is_heading(cells[0]):
                        # 首格是「教育背景」这类小标题：单独成行，后续内容另起一行，
                        # 否则整行变成一个长句，板块切分和条目切分都认不出来
                        lines.append(cells[0])
                        lines.append(' | '.join(cells[1:]))
                    else:
                        # 单元格用 | 分隔：板块切分按小标题走，条目切分按 | 拆字段，
                        # 比拼成一句话更接近这些模板的真实结构
                        lines.append(' | '.join(cells))
            else:                                # 段落
                if block.text.strip():
                    lines.append(block.text.strip())
        return '\n'.join(lines)
    except Exception:
        # .doc 旧二进制格式 python-docx 读不了，这里返回空串让上游报「无法提取文本」
        return ''


def extract_txt(path: str) -> str:
    with open(path, 'r', encoding='utf-8-sig', errors='ignore') as f:
        return f.read()


IMAGE_EXTS = {'png', 'jpg', 'jpeg', 'webp', 'bmp', 'tif', 'tiff'}
# 少于这个字数就认为 PDF 没有可用文字层（扫描件）
_PDF_TEXT_MIN = 40


class TextExtractError(Exception):
    """文本提取失败，message 直接给用户看"""


def extract_text_detail(path: str, *, allow_vision: bool = True) -> tuple[str, str]:
    """提取文本并返回 (文本, 来源)

    来源取值：pdf-text / pdf-ocr / docx / doc-convert / txt / image-ocr
    """
    ext = path.rsplit('.', 1)[-1].lower() if '.' in path else ''

    if ext == 'pdf':
        text = extract_pdf_text(path)
        if len(re.sub(r'\s', '', text)) >= _PDF_TEXT_MIN:
            return text, 'pdf-text'
        # 没有文字层：扫描件，走 OCR
        try:
            if not allow_vision:
                from services.resume_ocr import ocr_pdf
                return ocr_pdf(path), 'pdf-ocr'
            from services.resume_ocr import extract_text_from_scanned_pdf
            return extract_text_from_scanned_pdf(path), 'pdf-ocr'
        except Exception as e:
            raise TextExtractError(f'这份 PDF 没有文字层，扫描件识别也失败了：{e}')

    if ext == 'docx':
        text = extract_docx_text(path)
        if not text.strip():
            raise TextExtractError('Word 文档里没有可读文字（可能是纯图片排版）')
        return text, 'docx'

    if ext == 'doc':
        from services.doc_convert import DocConvertError, cleanup_converted, doc_to_docx, doc_to_text
        try:
            converted = doc_to_docx(path)
        except DocConvertError as e:
            # 转 docx 不可用时退一步，用 antiword/catdoc 拿纯文本
            try:
                return doc_to_text(path), 'doc-convert'
            except DocConvertError:
                raise TextExtractError(str(e))
        try:
            text = extract_docx_text(converted)
        finally:
            cleanup_converted(converted)
        if not text.strip():
            try:
                return doc_to_text(path), 'doc-convert'
            except DocConvertError:
                raise TextExtractError('这份 .doc 里没有读到文字')
        return text, 'doc-convert'

    if ext == 'txt':
        return extract_txt(path), 'txt'

    if ext in IMAGE_EXTS:
        try:
            if not allow_vision:
                from services.resume_ocr import ocr_image
                return ocr_image(path), 'image-ocr'
            from services.resume_ocr import extract_text_from_image
            return extract_text_from_image(path), 'image-ocr'
        except Exception as e:
            raise TextExtractError(f'图片识别失败：{e}')

    raise TextExtractError(f'暂不支持的文件类型：.{ext}')


def extract_text(path: str) -> str:
    """兼容旧调用：只返回文本，失败返回空串"""
    try:
        return extract_text_detail(path)[0]
    except TextExtractError:
        return ''


_RESUME_TERMS = SkillTerms([
    # 编程语言
    'Java', 'Python', 'Go', 'Golang', 'C++', 'C#', 'Rust', 'TypeScript', 'JavaScript',
    'Scala', 'Kotlin', 'Swift', 'PHP', 'Ruby', 'Shell', 'SQL',
    'Git', 'Maven', 'Gradle', 'CMake', 'Lua', 'Perl', 'MATLAB',
    # 前端框架
    'React', 'Vue', 'Angular', 'Svelte', 'Next.js', 'Nuxt', 'HTML', 'CSS',
    'Node.js', 'JS', 'TS', 'NodeJS', 'VueJS', 'ReactJS', 'jQuery', 'Webpack', 'Vite', 'Tailwind', 'Ant Design',
    'Element Plus', 'Taro', 'uni-app', 'Electron',
    # 后端框架
    'Spring Boot', 'SpringBoot', 'Spring Cloud', 'Django', 'Flask', 'FastAPI', 'Express', 'ELK',
    'MyBatis', 'Hibernate', 'Gin', 'gRPC', 'RESTful', 'Dubbo', 'Netty',
    'Quarkus', 'Koa', 'NestJS', 'Thrift', 'GraphQL',
    # 数据库
    'MySQL', 'PostgreSQL', 'Redis', 'MongoDB', 'Elasticsearch', 'SQLite',
    'Oracle', 'Memcached', 'ClickHouse', 'Neo4j', 'TiDB', 'HBase',
    'Cassandra', 'DynamoDB', 'InfluxDB', 'DuckDB', 'MariaDB',
    # AI/大模型
    '大模型', 'LLM', 'LangChain', 'RAG', 'Agent', 'Prompt Engineering',
    'NLP', 'CV', 'PyTorch', 'TensorFlow', 'Pandas', 'NumPy',
    'MCP 协议', 'MCP', 'Transformer', 'Stable Diffusion', 'Ollama', 'vLLM',
    'LangSmith', 'AutoGPT', 'Whisper', 'LoRA', 'PaddlePaddle', 'MindSpore',
    'OpenCV',
    # 大数据
    'Spark', 'Flink', 'Hadoop', 'Kafka', 'Hive', 'DataX', 'Kettle',
    'Airflow', 'Pulsar', 'Storm', 'Sqoop', 'Canal', 'Doris', 'StarRocks', 'Excel', 'Power BI', 'Tableau',
    'Presto', 'Trino', 'Superset', 'PowerBI',
    # 云原生/DevOps
    'Docker', 'Kubernetes', 'K8s', 'CI/CD', 'Jenkins', 'Terraform', 'Nginx',
    'Linux', 'AWS', '阿里云', '腾讯云', '华为云', 'Serverless', 'GitLab', 'GitLab CI', 'ArgoCD',
    'Prometheus', 'Grafana', 'Istio', 'Consul', 'Vault', 'Ansible', 'Vagrant',
    'Harbor', 'RabbitMQ', 'RocketMQ',
    # 公有云与云基础设施
    'GCP', 'Azure', 'EC2', 'S3', 'Lambda', 'VPC', 'CloudFormation',
    'CloudWatch', 'EKS', 'AKS', 'Serverless Framework',
    # 研发协作和测试工具
    'Jira', 'JUnit', 'JVM', 'MLOps', 'OAuth', 'Spring Security', 'WebSocket', 'Shell Scripting',
    'MyBatis-Plus', 'Tailwind CSS', '分布式训练',
    # 安全/测试
    '渗透测试', 'Burp Suite', 'Metasploit', 'Selenium', 'JMeter', 'Postman',
    'OWASP', 'Nessus', 'Wireshark', 'Appium', 'LoadRunner', 'SonarQube',
    'ZAP', 'Nmap', 'SIEM', 'IDS/IPS', 'Firewall', 'Cryptography',
    'Incident Response', 'Risk Assessment', 'Malware Analysis',
    'Digital Forensics', 'Zero Trust', 'WAF',
    # 前端框架补充
    'Jest', 'Vitest', 'Cypress', 'Playwright', 'Flutter', 'React Native',
    'Redux', 'Pinia', 'Zustand', 'SASS', 'Less',
    # 机器学习工程 / MLOps
    'Scikit-learn', 'XGBoost', 'LightGBM', 'CUDA', 'ONNX', 'Kubeflow',
    'MLflow', 'Feast', 'Feature Store', 'Model Serving', 'Data Pipeline',
    '机器学习', '深度学习', '强化学习', '计算机视觉', '自然语言处理',
    '特征工程', 'A/B Testing', '统计分析', 'Data Visualization',
    # 英文常见写法（文本写英文、标准名归一为中文，两侧都要能命中）
    'Machine Learning', 'Deep Learning', 'Penetration Testing',
    'REST APIs', 'REST API', 'Networking', 'IAM', 'Bash', 'Jupyter',
    'Responsive Design', 'Statistical Analysis', 'Data Pipelines',
    # 移动端
    'iOS', 'Android', 'Core Data', 'App Store', 'Firebase',
    'Push Notifications', 'SwiftUI', 'UIKit', 'ARKit',
    # 架构/分布式
    '微服务', 'Microservices', '分布式', '高并发', '架构设计', '分布式事务', '分布式缓存',
    '消息队列', '负载均衡', '服务网格', 'DDD', '链路追踪', 'SkyWalking',
    'Seata', 'Nacos', 'Sentinel',
])


def rule_based_extract(text: str) -> dict:
    """基于正则的快速提取，作为大模型解析的fallback"""
    result = {
        'name': '', 'phone': '', 'email': '',
        'skills': [], 'education': '', 'school': '',
        'experience': '', 'target_position': '',
    }

    # 纯文本导出常带有装饰分隔线和全角方括号，保留段落边界。
    text = re.sub(r'(?m)^[ \t]*[-=━═－—_]{3,}[ \t]*$', '', text)
    text = re.sub(r'(?m)^[ \t]*【([^】\n]{1,12})】[ \t]*$', r'\1', text)
    # 邮箱
    m = re.search(r'(?<![\w.+%-])[\w.+%-]+@[\w-]+\.[\w.-]+', text, re.ASCII)
    if m: result['email'] = m.group()

    # 手机号：兼容 13900001111 / 139 0000 1111 / 138-0013-8000 / +86 前缀
    m = re.search(r'(?<!\d)(?:\+?86[\s-]?)?(1[3-9]\d)[\s-]?(\d{4})[\s-]?(\d{4})(?!\d)', text)
    if m:
        result['phone'] = m.group(1) + m.group(2) + m.group(3)

    # 姓名（常见模式）
    for pat in [r'姓名[：:]\s*(\S{2,4})', r'名字[：:]\s*(\S{2,4})']:
        m = re.search(pat, text)
        if m:
            result['name'] = m.group(1)
            break
    # 兜底：简历首屏常把姓名单独放一行（没有「姓名：」标签），
    # 取前 6 行里第一个 2~4 字的中文短行，排除常见标题
    if not result['name']:
        from services.resume_text_blocks import is_heading
        skip = {'求职目标', '基本信息', '个人简历', '求职简历', '简历', '个人信息', '联系方式', '教育背景', '工作经历'}
        for line in text.splitlines()[:8]:
            s_line = line.strip()
            # 表格行取第一格（「陈嘉禾 | 求职意向：…」）
            first = re.split(r'\s*\|\s*|\t+|\s{2,}', s_line)[0].strip()
            for cand in (first, s_line):
                if not cand or cand in skip or is_heading(cand) or '：' in cand or ':' in cand:
                    continue
                if re.fullmatch(r'[\u4e00-\u9fa5]{2,4}', cand):
                    result['name'] = cand
                    break
                # 英文简历：John Smith / Li Si
                if re.fullmatch(r"[A-Z][A-Za-z.'-]+(?:\s+[A-Z][A-Za-z.'-]+){1,2}", cand) \
                        and not re.search(r'resume|curriculum|vitae', cand, re.I):
                    result['name'] = cand
                    break
            if result['name']:
                break

    hits = _RESUME_TERMS.find(text, resume=True, declared=_DECLARED_SKILLS)
    found = [label for label in _RESUME_TERMS.names.values() if label in hits]
    found.extend(label for label in hits if label.lower() not in _RESUME_TERMS.names)
    result['skills'] = found

    # 学历（中英双写法：英文简历写 Bachelor/Master/PhD）
    for edu in ['博士', '硕士', '本科', '大专']:
        if edu in text:
            result['education'] = edu
            break
    else:
        for pat, label in ((r'\bPh\.?D\b|Doctor', '博士'),
                           (r'\bMaster', '硕士'),
                           (r'\bBachelor', '本科'),
                           (r'\bAssociate', '大专')):
            if re.search(pat, text, re.I):
                result['education'] = label
                break

    # 学校
    # 注意不能用「大学」当标签再取后面的词：简历里「河南工业大学  本科」这种写法
    # 会把「本科」当成学校名（之前线上就抽成 school='本科'）。标签必须带冒号。
    m = re.search(r'(?:学校|院校|毕业院校)[：:]\s*(\S{2,20})', text)
    if m:
        result['school'] = re.sub(r'^(毕业于|就读于|来自)', '', m.group(1))
    else:
        m = re.search(r'([\u4e00-\u9fa5A-Za-z]{2,15}(?:大学|学院))', text)
        if m:
            result['school'] = re.sub(r'^(毕业于|就读于|来自)', '', m.group(1))

    # 岗位可含英文空格，遇到下一字段或句末即停止。
    target = re.search(
        r'(?:目标岗位|期望岗位|应聘岗位|求职意向|意向岗位|求职目标|应聘|求职)[：:][ \t]*'
        r'([^\r\n,，。;；|｜]{2,80})', text,
    )
    if target:
        result['target_position'] = re.split(
            r'\s+\S{1,8}[：:]|\s{2,}', target[1], maxsplit=1,
        )[0].strip()

    # 独立姓名行下面、联系方式上面的职位行（含中英文混排）。
    if not result['target_position'] and result['name']:
        role = header_target(text, result['name'])
        if role:
            result['target_position'] = role[0].strip()

    # 工作经验
    m = re.search(r'(?:工作经验|工作经历|工作年限)[：:]\s*(\S{2,20})', text)
    if m: result['experience'] = m.group(1)

    # 个人简介 / 自我评价 — 抓到两个换行之间的纯文本
    for label in ['个人简介', '自我评价', '自我介绍']:
        idx = text.find(label)
        if idx < 0: continue
        after = text[idx + len(label):]
        # 跳过冒号和分隔线
        after = re.sub(r'^[：:\s]*', '', after)
        after = re.sub(r'^[━═－—\s]+', '', after)
        # 取到下一个段落标题或文本结束
        m = re.search(r'([\s\S]+?)(?=\n\s*(?:项目|技能|工作|教育|求职|联系|个人信息|姓名[：:]|手机[：:]|邮箱[：:]|期望|个人简介|自我评价)|\Z)', after)
        if m:
            bio = m.group(1).strip()
            bio = re.sub(r'[━═－—]+', '', bio).strip()
            if len(bio) > 10:
                result['bio'] = bio[:300]
                break

    return result


def _parse_json_loose(text: str) -> dict | None:
    """容错解析模型输出（可能带 markdown 包裹或前后解释文字）"""
    if not text:
        return None
    try:
        return json.loads(text)
    except Exception:
        pass
    m = re.search(r'```(?:json)?\s*([\s\S]*?)```', text)
    if m:
        try:
            return json.loads(m.group(1))
        except Exception:
            pass
    m = re.search(r'\{[\s\S]*\}', text)
    if m:
        try:
            return json.loads(m.group(0))
        except Exception:
            pass
    return None


RESUME_EXTRACT_PROMPT = (
    '你是简历信息抽取器。只输出 JSON，不要任何解释或 markdown。\n'
    '规则：只抽有明确文本证据的内容；抽不到就留空字符串或空数组；禁止编造公司、学校、时间。\n'
    '返回字段：\n'
    '- name 姓名；phone 11 位手机号（去掉空格和横线）；email 邮箱；\n'
    '- school 学校全称；education 学历（博士/硕士/本科/大专）；\n'
    '- target_position 求职意向/期望岗位；location 现居城市；\n'
    '- experience 工作经历摘录（1-2 句）；bio 自我评价（≤200 字）；\n'
    '- skills 技术技能标签数组（保留原文写法）；\n'
    '- years_of_experience 经验年限，如 "3年"；\n'
    '- work_experience: [{company, position, location, startDate, endDate, current, description, technologies[], highlights[]}]，'
    '日期照抄原文，明确写有至今时 endDate 留空且 current=true；\n'
    '- education_items: [{institution, degree, field, startDate, endDate, highlights[]}]；\n'
    '- projects: [{name, role, startDate, endDate, description, technologies[], highlights[]}]。\n'
    '描述、简介、经历和 highlights 逐句摘录原文，保留原文数字与单位。不要改写，按原有项目分组。'
)


def deepseek_extract(text: str) -> dict | None:
    """用大模型抽取简历字段（走 services/llm.py 的统一路由层）

    与模型配置页联动：管理员关掉 AI 或处于 Mock 模式时直接返回 None，
    由规则路径兜底。Mock 返回的是示例简历（张小明），绝不能当解析结果用。
    """
    if not text or not text.strip():
        return None
    try:
        from services.llm import complete, LLMTier, is_mock_mode, is_global_enabled
        if is_mock_mode() or not is_global_enabled():
            return None
        result = complete(
            LLMTier.FAST,
            RESUME_EXTRACT_PROMPT,
            [{'role': 'user', 'content': f'简历原文：\n{text[:6000]}'}],
            json_mode=True,
            max_tokens=2600,
        )
    except Exception:
        # 没配 key / 网络不通 / 上游 5xx —— 一律回退规则路径，不要让上传失败
        return None

    raw = result.get('raw') or _parse_json_loose(result.get('text', ''))
    if not isinstance(raw, dict):
        return None
    return raw


def _grounded_fields(proposed, source):
    """Use literal facts for import. Rewording belongs in the optional polishing step."""
    if not isinstance(proposed, dict):
        return {}
    compact = ''.join(source.split()).casefold()

    def excerpt(value):
        if not isinstance(value, str):
            return ''
        raw = value.strip()
        return raw if raw and ''.join(raw.split()).casefold() in compact else ''

    fields = {}
    for key in ('name', 'email', 'school', 'education', 'target_position', 'location',
                'experience', 'bio', 'years_of_experience'):
        if value := excerpt(proposed.get(key)):
            fields[key] = value
    phone = proposed.get('phone')
    if (isinstance(phone, str) and re.fullmatch(r'1[3-9]\d{9}', phone)
            and phone in re.sub(r'[\s-]', '', source)):
        fields['phone'] = phone

    for group, titles in (('work_experience', ('company', 'position')),
                          ('education_items', ('institution', 'field', 'degree')),
                          ('projects', ('name', 'role'))):
        rows = proposed.get(group)
        if not isinstance(rows, list):
            continue
        saved = []
        for row in rows:
            if not isinstance(row, dict) or not excerpt(row.get(titles[0])):
                continue
            item = {}
            for key in (*titles, 'startDate', 'endDate', 'location', 'description', 'gpa'):
                if value := excerpt(row.get(key)):
                    item[key] = value
            if row.get('current') is True and re.search(r'至今|\bpresent\b', source, re.I):
                item['current'] = True
            if isinstance(row.get('highlights'), list):
                item['highlights'] = [s for raw in row['highlights'] if (s := excerpt(raw))]
            if isinstance(row.get('technologies'), list):
                terms = SkillTerms(row['technologies'])
                item['technologies'] = list(terms.find(source, resume=True))
            saved.append(item)
        if saved:
            fields[group] = saved
    return fields


def parse_resume(file_path: str, *, use_ai: bool = False, include_source: bool = False) -> dict:
    """主入口：提取文本（文本层 / OCR / .doc 转换）→ 大模型优先 → 规则兜底"""
    try:
        text, via = extract_text_detail(file_path, allow_vision=use_ai)
    except TextExtractError as e:
        return {'success': False, 'message': str(e), 'data': {}}
    if not text.strip():
        return {'success': False, 'message': '无法提取文本内容', 'data': {}}

    # 大模型优先
    llm_result = deepseek_extract(text) if use_ai else None

    # 规则兜底
    rule_result = rule_based_extract(text)

    final = {**rule_result, **_grounded_fields(llm_result, text)}
    candidates = (llm_result or {}).get('skills')
    if isinstance(candidates, list):
        # Preserve local evidence even beyond the model input window. Reject
        # malformed or unsupported model suggestions before saving tags.
        extra = [s.strip() for s in candidates[:100] if isinstance(s, str)
                 and re.fullmatch(r'[\w .+#/&-]{1,64}', s.strip()) and not s.strip().isdigit()]
        terms = SkillTerms([*rule_result['skills'], *extra])
        hits = terms.find(text, resume=True)
        final['skills'] = list(dict.fromkeys([*rule_result['skills'], *hits]))

    # 质检：置信度评分 + 原文溯源
    from services.quality_checker import score_skills, trace_skills
    scored = score_skills(final.get('skills', []), text, method='deepseek' if llm_result else 'rule_based')
    traces = trace_skills(final.get('skills', []), text)

    return {
        'success': True,
        **({'source_text': text} if include_source else {}),
        'data': {
            **final,
            'raw_text_preview': text[:3000],
            'extract_via': via,
            'method': 'deepseek' if llm_result else 'rule_based',
            'quality': {
                'scored_skills': scored,
                'traces': traces,
                'confidence_avg': round(sum(s['confidence'] for s in scored) / max(len(scored), 1), 2),
                'verified_count': sum(1 for s in scored if s['status'] == 'verified'),
                'unconfirmed_count': sum(1 for s in scored if s['status'] == 'unconfirmed'),
            },
        }
    }


# ================= JD 专用技能提取（幻觉防控口径，@owner: 佳豪） =================

_JD_SKILLS = [
    'a/b testing', 'agent', 'agile', 'agile scrum', 'airflow', 'android', 'angular', 'ansible',
    'api testing', 'app store', 'auto scaling', 'aws', 'azure', 'backup recovery', 'bash', 'bdd',
    'burp suite', 'c#', 'c++', 'cassandra', 'ci/cd', 'clickhouse', 'code review', 'competitive analysis',
    'core data', 'cost optimization', 'cryptography', 'css', 'cuda', 'cypress', 'data analysis', 'data pipeline',
    'data visualization', 'deep learning', 'distributed', 'distributed training', 'django', 'docker', 'dubbo', 'dynamodb',
    'elasticsearch', 'electron', 'express', 'fastapi', 'feature engineering', 'feature store', 'firebase', 'firewall',
    'flask', 'flink', 'flutter', 'gcp', 'gin', 'git', 'go', 'gradle',
    'grafana', 'graphql', 'grpc', 'hadoop', 'helm', 'hibernate', 'high availability', 'high concurrency',
    'hive', 'html', 'iam', 'ids/ips', 'incident response', 'ios', 'istio', 'java',
    'javascript', 'jenkins', 'jest', 'jira', 'jmeter', 'jquery', 'junit', 'jvm',
    'k8s', 'kafka', 'kotlin', 'kpi definition', 'kubernetes', 'langchain', 'linux', 'llm',
    'load balancing', 'lora', 'machine learning', 'maven', 'microservices', 'mlops', 'mobile ui design', 'model serving',
    'mongodb', 'mybatis', 'mybatis-plus', 'mysql', 'nacos', 'neo4j', 'netty', 'networking',
    'next.js', 'nginx', 'nlp', 'nmap', 'node.js', 'numpy', 'oauth', 'onnx',
    'opencv', 'oracle', 'owasp', 'pandas', 'penetration testing', 'performance optimization', 'performance testing', 'performance tuning',
    'php', 'postgresql', 'postman', 'presto', 'prometheus', 'prompt engineering', 'push notifications', 'python',
    'pytorch', 'query optimization', 'rabbitmq', 'rag', 'react', 'react native', 'redis', 'redux',
    'regression testing', 'replication', 'responsive design', 'rest', 'rest api', 'rest apis', 'risk assessment', 'roadmap planning',
    'rocketmq', 'ruby', 'rust', 'scala', 'scrum', 'security', 'security groups', 'selenium',
    'sentinel', 'serverless', 'shell', 'shell scripting', 'siem', 'spark', 'spring boot', 'spring cloud',
    'spring security', 'sql', 'sqlite', 'stakeholder management', 'statistical analysis', 'svelte', 'swift', 'system design',
    'tailwind css', 'tdd', 'tensorflow', 'terraform', 'test automation', 'transformer', 'trino', 'typescript',
    'unit testing', 'user research', 'vite', 'vpn', 'vue', 'webpack', 'websocket', 'whisper',
    'excel', 'tableau', 'power bi', 'powerbi', 'golang', 'springboot', 'nodejs',
    'wireframing', 'wireshark', '分布式', '大模型', '微服务', '高并发',
]

_JOB_TERMS = SkillTerms(_JD_SKILLS)

# Only supplement explicit skill fields. Reading a job title or a department
# in a paragraph is not evidence of the applicant's ability.
_DECLARED_SKILLS = frozenset(
    (set(_JOB_TERMS.names) | set(SKILL_TRANSLATIONS.values()) | {'数据分析', '高可用'})
    - _RESUME_TERMS.names.keys()
)


def _jd_rule_extract(text: str) -> list[tuple[str, list[str]]]:
    """Keep source sentences at the position of each literal requirement."""
    from services.skill_synonyms import SYNONYM_MAP
    hits = _JOB_TERMS.find(text)
    found = {}
    for term in _JD_SKILLS:
        if term not in hits:
            continue
        canonical = next((std for std, syns in SYNONYM_MAP.items() if term == std or term in syns), term)
        found.setdefault(canonical, hits[term])
    return list(found.items())


def _jd_llm_extract(text: str):
    """JD 专用 LLM 提取：强制逐条返回原文证据。"""
    try:
        from services.llm import complete, LLMTier
        result = complete(
            LLMTier.FAST,
            '你是岗位描述（JD）技能解析器。只提取正文中明确出现的技术技能、编程语言、框架、工具、平台。'
            '禁止推测、禁止补充正文没有的技能。返回 JSON：'
            '{"skills":[{"skill":"技能名","evidence":"包含该技能的原文句子"}]}',
            [{'role': 'user', 'content': f'岗位描述：\n{text[:6000]}'}],
            json_mode=True, max_tokens=1500,
        )
        data = result.get('raw') or _parse_json_loose(result.get('text', ''))
        items = data.get('skills') if isinstance(data, dict) else None
        return items if isinstance(items, list) else []
    except Exception:
        return []


def extract_jd_skills(text: str, *, use_ai: bool = False) -> dict:
    """JD 技能提取。模型与规则均需保留原文证据。"""
    from services.skill_synonyms import SYNONYM_MAP
    rule_items = _jd_rule_extract(text)
    llm_items = _jd_llm_extract(text) if use_ai else []
    _dict_lower = {s.lower() for s in _JD_SKILLS}

    merged: list[dict] = []
    novel_candidates: list[dict] = []
    seen: set[str] = set()

    literal = dict(rule_items)
    for it in llm_items:
        if not isinstance(it, dict):
            continue
        s = str(it.get('skill', '')).strip()
        if not s or len(s) > 128:
            continue
        canonical = s.lower()
        for std, syns in SYNONYM_MAP.items():
            if s.lower() == std or s.lower() in syns:
                canonical = std
                break
        if canonical in seen:
            continue
        quote = verify_skill_quote(text, s, str(it.get('evidence', '')))
        # Open vocabulary is useful for emerging roles, but never merge an
        # unreviewed concept into the canonical skill graph.
        if canonical not in _dict_lower and canonical not in SYNONYM_MAP:
            if quote is not None:
                seen.add(canonical)
                novel_candidates.append({'skill': s, 'evidence': quote,
                                         'status': 'review_required'})
            continue
        quotes = [quote['quote']] if quote is not None else literal.get(canonical)
        if not quotes:
            continue
        seen.add(canonical)
        merged.append({'skill': canonical, 'evidence': quotes})

    for canon, ev in rule_items:
        if canon not in seen:
            seen.add(canon)
            merged.append({'skill': canon, 'evidence': ev})

    # Longest-match selection has already removed nested terms at the same
    # position. Do not discard separate mentions of SQL or Java elsewhere.
    final_items = sorted(merged, key=lambda x: -len(x['skill']))
    skills = [m['skill'] for m in final_items]
    evidence = {m['skill']: m['evidence'] for m in final_items}
    return {'skills': skills, 'evidence': evidence,
            'novel_candidates': novel_candidates,
            'method': 'llm+rule' if llm_items else 'rule'}
