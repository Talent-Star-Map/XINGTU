"""Offline regressions at the resume, job description and diagnosis boundaries."""
import unittest
from unittest.mock import patch

from services import resume_parser as parser
from services.evidence_extraction import verify_skill_quote
from services.match_analyzer import extract_profile_features
from services.quality_checker import score_skills, trace_skills
from services.skill_synonyms import is_synonym, learning_name, normalize_skill


class SkillEvidenceTests(unittest.TestCase):
    def test_resume_supports_tools_and_versions_once(self):
        text = ('专业技能：Python3.11、Java17、C++17、C#、Node.js、Golang、K8s、Vue3、SpringBoot\n'
                '报表：Excel、Power BI、Tableau、HBase、HBase')
        tags = [learning_name(s) for s in parser.rule_based_extract(text)['skills']]
        self.assertCountEqual(tags, ['Python', 'Java', 'C++', 'C#', 'Node.js', 'Go', 'Kubernetes', 'Vue',
                                     'Spring Boot', 'Excel', 'Power BI', 'Tableau', 'HBase'])

    def test_exclusions_and_other_people_are_not_personal_skills(self):
        text = ('目标岗位：Java工程师\n邮箱 sql@python.com\nhttps://example.org/Redis\n'
                '队友负责 Spark 和 Hadoop；我负责可视化，使用 Tableau。\n'
                '不熟悉 Docker，计划学习 Go。I go to the library. Excellent communication skills.')
        self.assertEqual(parser.rule_based_extract(text)['skills'], ['Tableau'])

    def test_targets_negated_lists_and_ambitions_are_not_evidence(self):
        text = ('王示例\nJava工程师\nhello+cv@example.org\n'
                '想学 C++，不熟悉 Python, Scala, Rust。我使用 JavaScript。\n'
                '未用过 Vue，期望从事 Docker 开发。目标岗位：Go开发  专业技能：SQL、Excel')
        row = parser.rule_based_extract(text)
        self.assertCountEqual(row['skills'], ['JavaScript', 'SQL', 'Excel'])
        self.assertEqual(row['target_position'], 'Go开发')
        self.assertFalse(trace_skills(['Python'], text)[0]['found'])
        self.assertTrue(trace_skills(['Python'], text + '。使用 Python 做过爬虫。')[0]['found'])
        header = parser.rule_based_extract('王示例\nJava工程师\nhello+cv@example.org\n熟悉 Excel')
        self.assertEqual(header['target_position'], 'Java工程师')
        self.assertEqual(header['skills'], ['Excel'])

    def test_contacts_next_to_chinese_and_dense_ocr_text(self):
        from services.resume_polish import mask_contacts
        text = 'x' * 20000 + '\n邮箱test.1+cv@example.org联系电话13800000000'
        self.assertEqual(parser.rule_based_extract(text)['email'], 'test.1+cv@example.org')
        self.assertTrue(mask_contacts(text).endswith('邮箱[邮箱已隐藏]联系电话[电话已隐藏]'))

    def test_no_partial_verification(self):
        text = 'JS 应用：JavaScript，MySQL 和 MongoDB。'
        skills = ['Java', 'SQL', 'Go', 'JavaScript']
        self.assertEqual([row['matched_in_text'] for row in score_skills(skills, text)], [False]*3+[True])
        self.assertEqual([row['found'] for row in trace_skills(skills, text)], [False]*3+[True])
        self.assertIsNone(verify_skill_quote('JavaScript', 'Java', 'Java'))
        self.assertIsNone(verify_skill_quote('MySQL', 'SQL', 'SQL'))
        self.assertIsNone(verify_skill_quote('user@python.com', 'Python', 'python'))
        second = verify_skill_quote('JavaScript 和 Java', 'Java', 'Java')
        self.assertEqual(second['start'], len('JavaScript 和 '))

    def test_dotted_names_and_distinct_positions(self):
        text = '需要 Node.js、Next.js、Java、JavaScript、MySQL 和 SQL。Go 语言，React Native 和 React。'
        parsed = parser.extract_jd_skills(text)
        self.assertCountEqual(parsed['skills'], ['node.js', 'next.js', 'java', 'javascript', 'mysql', 'sql',
                                                  'go', 'react native', 'react'])
        for skill, quotes in parsed['evidence'].items():
            self.assertTrue(all(quote in text and skill in quote.lower() for quote in quotes))
        alone = parser.extract_jd_skills('React Native 和 MySQL，I go to the library.')
        self.assertCountEqual(alone['skills'], ['react native', 'mysql'])

    def test_resume_list_uses_job_terms_without_promoting_prose(self):
        row = parser.rule_based_extract(
            'Skills: User Research, API Testing, Query Optimization\n'
            '专业技能：Jira、用户研究、接口测试、特征工程、数据分析、MLOps。'
            '未熟练掌握 SQL、Vue；队友负责 Spring Security。'
            "My teammate used JUnit. I haven't used Redis. 计划学习的技能：SQL、TDD。")
        self.assertCountEqual(row['skills'], ['User Research', 'API Testing', 'Query Optimization',
                                              'Jira', '用户研究', '接口测试', '特征工程', '数据分析', 'MLOps'])
        self.assertEqual(parser.rule_based_extract(
            'Security is handled by other teams. We rest after work. '
            '职位名称：数据分析师。用户研究报告将另行提供。技能：虚构词、User Researcher')['skills'], [])

    def test_repeated_verbs_slashes_and_capitalization(self):
        source = ('团队成员使用 Jira，计划掌握的技能：Python、SQL。\n'
                  '熟练掌握用户研究/接口测试，熟悉 Query Optimization、IDS/IPS、QUERY OPTIMIZATION。')
        skills = parser.rule_based_extract(source)['skills']
        self.assertCountEqual(skills, ['用户研究', '接口测试', 'Query Optimization', 'IDS/IPS'])
        self.assertTrue(all(row['found'] for row in trace_skills(skills, source)))

    def test_plans_and_others_stay_out_of_evidence(self):
        source = ('尚未熟练使用 Jira、SQL，想熟练掌握 Python。'
                  '同事熟练掌握 Redis。I plan to learn TDD. I use Excel.')
        self.assertEqual(parser.rule_based_extract(source)['skills'], ['Excel'])
        self.assertFalse(any(s['found'] for s in trace_skills(['SQL', 'Python', 'Jira', 'Redis', 'TDD'], source)))
        self.assertCountEqual(parser.rule_based_extract(
            '计划学习 SQL，实际已使用 Jira。专业技能\n用户研究、API Testing。')['skills'],
            ['Jira', '用户研究', 'API Testing'])

    def test_model_cannot_invent_credentials_or_erase_local_skills(self):
        source = ('姓名：王示例\n手机：13800000000\n我负责课程平台，使用 JavaScript 和 FluxDBX。'
                  '团队同事负责 Kafka。\n' + '练习。'*2300 + '使用 MySQL。')
        proposed = {'name': '其他姓名', 'phone': '13600000000', 'experience': '年收入超过一千万元',
                    'skills': ['Java', 'SQL', 'Kafka', 'FluxDBX', '虚构标签', None, {}, 123],
                    'projects': [{'name':'凭空捏造'}, {'name':'课程平台', 'technologies':['Java', 'JavaScript'],
                                  'highlights':['我负责课程平台', '部署后转化率增长了 95%']}]}
        with patch.object(parser, 'extract_text_detail', return_value=(source,'text')), \
                patch.object(parser, 'deepseek_extract', return_value=proposed):
            row = parser.parse_resume('example.txt', use_ai=True)['data']
        self.assertCountEqual(row['skills'], ['JavaScript', 'FluxDBX', 'MySQL'])
        self.assertEqual(row['phone'], '13800000000')
        self.assertEqual(row['name'], '王示例')
        self.assertNotIn('一千万元', row.get('experience', ''))
        self.assertEqual(row['projects'], [dict(name='课程平台', technologies=['JavaScript'], highlights=['我负责课程平台'])])

    def test_matching_text_does_not_trigger_model_extraction(self):
        with patch.object(parser, 'deepseek_extract') as provider:
            p = extract_profile_features('专业技能：Python、SQL、Excel', 'resume_text')
        provider.assert_not_called()
        self.assertCountEqual(p['skills'], ['SQL', 'Python', 'Excel'])

    def test_shared_aliases_do_not_upgrade_distinct_skills(self):
        for a,b in [('Excel','Word'), ('Excel','PPT'), ('Sass','Less'), ('高并发','高可用'),
                    ('Docker','container'), ('Flutter','Dart'), ('C++','C语言'), ('S3','S4'), ('EC2','EC3')]:
            with self.subTest(a=a,b=b):
                self.assertFalse(is_synonym(a,b))
                self.assertTrue(set(normalize_skill(a)).isdisjoint(normalize_skill(b)))
        for a,b in [('K8s','Kubernetes'), ('Go','Golang'), ('Python3.11','Python'), ('Vue3','Vue')]:
            self.assertTrue(is_synonym(a,b))


if __name__ == '__main__':
    unittest.main()
