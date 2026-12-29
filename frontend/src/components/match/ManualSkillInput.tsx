import LiveSearchInput from '../LiveSearchInput'
import { useState } from 'react'
import { Check, Plus, Search, X } from 'lucide-react'

import { splitSkillLabels } from '../../lib/userSkills'

interface Props {
  tags: string[]
  onTagsChange: (skills: string[]) => void
}

const SKILL_CATEGORIES: { name: string; skills: string[] }[] = [
  { name: '编程语言', skills: ['Java', 'Python', 'Go', 'C++', 'Rust', 'TypeScript', 'JavaScript', 'Scala', 'Kotlin', 'Swift', 'PHP', 'Ruby', 'Shell', 'SQL', 'Git', 'Maven', 'Gradle', 'MATLAB'] },
  { name: '前端框架', skills: ['React', 'Vue', 'Angular', 'Svelte', 'Next.js', 'HTML', 'CSS', 'Node.js', 'Webpack', 'Vite', 'Tailwind CSS', 'Ant Design', 'Element Plus', 'Taro', 'uni-app', 'Electron'] },
  { name: '后端框架', skills: ['Spring Boot', 'Spring Cloud', 'Django', 'Flask', 'FastAPI', 'Express', 'MyBatis', 'Hibernate', 'Gin', 'gRPC', 'RESTful', 'Dubbo', 'Netty', 'Koa', 'NestJS', 'GraphQL'] },
  { name: '数据库',   skills: ['MySQL', 'PostgreSQL', 'Redis', 'MongoDB', 'Elasticsearch', 'SQLite', 'Oracle', 'Memcached', 'ClickHouse', 'Neo4j', 'TiDB', 'HBase', 'Cassandra', 'InfluxDB', 'DuckDB', 'MariaDB'] },
  { name: 'AI/大模型', skills: ['大模型', 'LLM', 'LangChain', 'RAG', 'Agent', 'Prompt Engineering', 'NLP', 'CV', 'PyTorch', 'TensorFlow', 'Pandas', 'NumPy', 'Transformer', 'Stable Diffusion', 'Ollama', 'vLLM', 'LoRA', 'PaddlePaddle', 'MindSpore', 'OpenCV'] },
  { name: '大数据',   skills: ['Spark', 'Flink', 'Hadoop', 'Kafka', 'Hive', 'HBase', 'DataX', 'Kettle', 'Airflow', 'ClickHouse', '数据仓库', 'ETL', 'Pulsar', 'Storm', 'Sqoop', 'Canal', 'Doris', 'StarRocks', 'Presto', 'Trino', 'Superset'] },
  { name: '云原生/DevOps', skills: ['Docker', 'Kubernetes', 'K8s', 'CI/CD', 'Jenkins', 'Terraform', 'Nginx', 'Linux', 'AWS', '阿里云', '腾讯云', '微服务', 'Serverless', 'GitLab', 'ArgoCD', 'Prometheus', 'Grafana', 'Istio', 'Consul', 'Ansible', 'Harbor', 'RabbitMQ'] },
  { name: '安全/测试', skills: ['渗透测试', 'Burp Suite', 'Metasploit', 'Selenium', 'JMeter', 'Postman', '安全架构', 'SDL', 'DevSecOps', 'OWASP', 'Nessus', 'Wireshark', 'Appium', 'LoadRunner', 'SonarQube', 'ZAP', 'SQL 注入', 'XSS'] },
  { name: '架构/分布式', skills: ['分布式', '微服务', '高并发', '架构设计', '分布式事务', '分布式缓存', '消息队列', 'RabbitMQ', 'RocketMQ', '负载均衡', '服务网格', 'DDD', 'CAP 理论', '服务治理', '链路追踪', 'SkyWalking', 'Seata', 'Nacos', 'Sentinel'] },
]

const allSkills = Array.from(new Set(SKILL_CATEGORIES.flatMap(c => c.skills)))
const keyOf = (skill: string) => skill.trim().toLowerCase()

export default function ManualSkillInput({ tags, onTagsChange }: Props) {
  const [search, setSearch] = useState('')
  const [activeCat, setActiveCat] = useState(0)
  const query = keyOf(search)
  const options = query ? allSkills.filter(s => keyOf(s).includes(query)) : SKILL_CATEGORIES[activeCat].skills
  const selected = new Set(tags.map(keyOf))
  const toggle = (s: string) => onTagsChange(selected.has(keyOf(s))
    ? tags.filter(t => keyOf(t) !== keyOf(s)) : [...tags, s])
  function add() {
    if (!query || selected.has(query)) return
    const added: string[] = []
    for (const name of splitSkillLabels(search)) {
      const key = keyOf(name)
      if (selected.has(key)) continue
      selected.add(key)
      added.push(allSkills.find(s => keyOf(s) === key) || name)
    }
    if (!added.length) return
    onTagsChange([...tags, ...added])
    setSearch('')
  }

  return <div className="xt-pop space-y-3 text-sm">
    <div className="flex flex-wrap gap-2 items-center">
      <span className="xt-muted" role="status">已选择 {tags.length} 项技能</span>
      {tags.map(tag => <button key={tag} className="xt-tag" data-hit="true"
        onClick={() => toggle(tag)} aria-label={`移除 ${tag}`}>{tag}<X className="size-3 shrink-0" /></button>)}
    </div>
    <div className="flex gap-2 xt-search">
      <div className="relative flex-1 min-w-0">
        <Search className="absolute left-3 top-1/2 -translate-y-1/2 size-4 xt-muted pointer-events-none" />
        <LiveSearchInput value={search} onValueChange={setSearch} maxLength={80}
          onKeyDown={e => { if (e.key === 'Enter' && !e.repeat) { e.preventDefault(); add() } }}
          aria-label="搜索或添加技能" placeholder="搜索或输入技能名称" className="w-full pl-10 pr-8" />
        {!!search && <button onClick={() => setSearch('')} aria-label="清除技能搜索"
          className="absolute top-1/2 right-1 -translate-y-1/2 p-2"><X className="size-4" /></button>}
      </div>
      <button onClick={add} disabled={!query || selected.has(query)} className="xt-secondary">
        <Plus className="size-4" />{selected.has(query) ? '已添加' : '添加'}
      </button>
    </div>
    {!query && <div className="flex flex-wrap gap-x-3 gap-y-1" aria-label="技能类别">
      {SKILL_CATEGORIES.map(({ name }, i) => <button key={name} aria-pressed={activeCat === i}
        className="xt-category" onClick={() => setActiveCat(i)}>{name}</button>)}
    </div>}
    <div className="flex flex-wrap gap-2">
      {options.map(s => <button key={s} className="xt-tag" aria-pressed={selected.has(keyOf(s))}
        onClick={() => toggle(s)}>{selected.has(keyOf(s)) && <Check className="size-3" />}{s}</button>)}
      {!options.length && <span className="xt-muted">可直接添加输入的技能。</span>}
    </div>
  </div>
}
