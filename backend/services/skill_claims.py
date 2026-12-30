"""Concrete skill evidence for posting, candidate and career matching.

Search can suggest related concepts. A person can be credited or surfaced to
a recruiter only for a named skill or a concrete alias. A stated version
supports its own family, never the converse.
"""
import re

from services.skill_synonyms import ADJACENT_SKILLS, SKILL_TRANSLATIONS, SYNONYM_MAP, VERSIONED_SKILL


# Only these complete alias groups are specific enough for matching.
_GROUPS = """
typescript c go rust kotlin scala r语言 sql react sass jquery svelte
django flask fastapi express node.js mysql postgresql mongodb nosql
sqlite oracle cassandra flink storm 大数据 机器学习 pytorch tensorflow
keras scikit-learn pandas numpy 数据科学 agent langchain aigc docker
容器 devops jenkins ansible maven gradle 阿里云 腾讯云 aws azure gcp
rocketmq 分布式 高并发 restful graphql websocket grpc
android flutter uni-app markdown 办公软件 excel ppt word
""".split() + ['tailwind css', 'spring cloud', 'sql server', 'high availability', 'react native', 'power bi']
_GROUPS.extend(name.lower() for name in SKILL_TRANSLATIONS)
_SPECIFIC = {
    'mybatis': ['mybatis 框架', 'mybatis框架'], 'hibernate': ['hibernate框架'],
    'java': ['jdk'], 'javascript': ['js'], 'c++': ['cpp', 'c plus plus'],
    'vue': ['vuejs', 'vue.js'], 'angular': ['ng'],
    'spring': ['spring 框架', 'spring框架', 'spring framework', 'java spring'],
    'spring boot': ['springboot', 'spring-boot'], 'spring mvc': ['springmvc'],
    'laravel': ['laravel框架'], 'gin': ['gin框架'],
    'redis': ['redis 缓存', 'redis数据库'], 'elasticsearch': ['elastic search', 'es'],
    'hbase': ['hbase数据库'], 'neo4j': ['neo4j图数据库'],
    'hadoop': ['apache hadoop'], 'spark': ['apache spark'],
    'kafka': ['apache kafka', 'kafka消息队列'], 'hive': ['hive数据仓库', 'apache hive'],
    '深度学习': ['deep learning', 'dl'], '计算机视觉': ['computer vision', 'cv'],
    'nlp': ['自然语言处理', 'natural language processing'],
    '数据分析': ['data analysis'], '数据挖掘': ['data mining'], '推荐系统': ['recommender system'],
    '大模型': ['llm', 'large language model', '大语言模型'],
    'rag': ['retrieval augmented generation', '检索增强生成'],
    '向量数据库': ['vector database', 'vectordb'], 'transformer': ['transformer模型'],
    'prompt engineering': ['提示词工程', '提示工程'],
    'kubernetes': ['k8s', 'kube'], 'ci/cd': ['cicd', 'ci cd', 'ci / cd'],
    'linux': ['linux系统'], 'git': ['git管理'], 'nginx': ['nginx服务器'],
    '云计算': ['cloud computing'], 'rabbitmq': ['rabbit mq'], 'dubbo': ['apache dubbo'],
    '微服务': ['microservice', 'microservices'], '架构设计': ['软件架构设计'],
    'ios': ['ios开发'], '小程序': ['miniprogram', '小程序开发'],
    '网络安全': ['cybersecurity'], '渗透测试': ['penetration testing', 'pentest'],
    '区块链': ['blockchain'], '物联网': ['iot', 'internet of things'],
    'ar': ['增强现实'], 'vr': ['虚拟现实'], 'shell': ['shell脚本', 'shell编程', 'shell scripting'],
}
_ALIASES = {name.casefold(): group for group in _GROUPS for name in SYNONYM_MAP[group]}
_ALIASES.update({name.casefold(): group for group, names in _SPECIFIC.items() for name in names})
_ALIASES['py'] = 'python'


# A complete technology in a job search has boundaries, even next to Chinese
# text. Keep incomplete, ambiguous phrases and company names as literal searches.
_SEARCH_NAMES = set(_GROUPS) | set(_SPECIFIC) | {'ai', 'python', 'c#', 'php', 'html', 'css', 'http', 'https'}
_SEARCH_WORDS = {}
for _name in sorted(_SEARCH_NAMES.union(_ALIASES)):
    if re.fullmatch(r'[a-z][a-z0-9+#.]*', _name):
        _SEARCH_WORDS.setdefault(_ALIASES.get(_name, _name), []).append(_name)


def technology_words(keyword: str) -> tuple[str, ...]:
    """Only known terms and their concrete aliases, never arbitrary user patterns."""
    word = keyword.casefold()
    names = _SEARCH_WORDS.get(_ALIASES.get(word, word), ())
    if word not in names or word[-1].isdigit():
        return ()
    return tuple(names)


def technology_pattern(words: tuple[str, ...]) -> str:
    # JS in Node.js and C in C# / C++ are not separate terms. Allow Java17.
    return r'(?i)(?<![a-z0-9.])(?:' + '|'.join(map(re.escape, words)) + r')(?![a-z+#])'


def forms(name: str) -> tuple[str, ...]:
    """Most specific first. Python 3.11 supplies 3.11, 3 and Python."""
    key = ' '.join(name.casefold().split())
    if not key:
        return ()
    if key[-1].isdecimal() and (match := VERSIONED_SKILL.fullmatch(key)):
        base = _ALIASES.get(match[1], match[1])
        version = key[len(match[1]):].strip().removeprefix('v')
        parts = version.split('.')
        if len(parts) > 4:
            return (key,)
        return (*[base + ' ' + '.'.join(parts[:i]) for i in range(len(parts), 0, -1)], base)
    return (_ALIASES.get(key, key),)


def family(name: str) -> str:
    keys = forms(name)
    return keys[-1] if keys else ''


def requirements(names):
    """Deduplicate aliases before scoring. A more specific label subsumes its parent."""
    labels, parents = {}, set()
    for name in names:
        if isinstance(name, str) and (keys := forms(name)):
            labels.setdefault(keys[0], name.strip())
            parents.update(keys[1:])
    return {key: label for key, label in labels.items() if key not in parents}


def evidence(names):
    result = {}
    for name in names:
        keys = forms(name) if isinstance(name, str) else ()
        if keys:
            result[keys[0]] = name.strip()
            for key in keys[1:]:
                result.setdefault(key, name.strip())
    return result


_RELATED = {family(key): tuple(map(family, items)) for key, items in ADJACENT_SKILLS.items()}
for a, b in [('react', 'react native'), ('spring', 'spring boot'), ('spring', 'spring mvc'),
             ('spring boot', 'spring cloud'), ('docker', 'docker compose')]:
    _RELATED[a] = (*_RELATED.get(a, ()), b)
    _RELATED[b] = (*_RELATED.get(b, ()), a)


def related(name, profile):
    root = family(name)
    if root in profile:
        return profile[root], '核对版本'
    for other in _RELATED.get(root, ()):
        if other in profile:
            return profile[other], '有相关基础'
    return None, ''


_LABELS = re.compile(r'([,，、;；\n\r\t|｜/]+)')
_COMPOUNDS = {'ci/cd', 'tcp/ip', 'ui/ux', 'ux/ui', 'ar/vr', 'a/b', 'pl/sql', 'i/o', 'ids/ips', 'a/b testing', 'a/b测试'}


def split_labels(value: str | list | tuple) -> list[str]:
    """Preserve structured labels verbatim. Only legacy text uses slash as a delimiter."""
    if isinstance(value, (tuple, list)):
        return [item.strip() for item in value if isinstance(item, str) and item.strip()]
    if not isinstance(value, str):
        return []
    parts = _LABELS.split(value)
    labels = []
    for i in range(0, len(parts), 2):
        label = parts[i].strip()
        if not label:
            continue
        if i and parts[i - 1] == '/' and labels:
            pair = f'{labels[-1]}/{label}'
            if pair.casefold() in _COMPOUNDS:
                labels[-1] = pair
                continue
        labels.append(label)
    return labels
