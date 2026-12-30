"""Behavior across matching, exposure to employers and career recommendations."""
from itertools import permutations
import os
from pathlib import Path
import sys
import unittest
from uuid import uuid4

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
os.environ.update(DATABASE_URL='sqlite:///:memory:', JWT_SECRET=uuid4().hex + uuid4().hex,
                  DEEPSEEK_API_KEY='')

from services import dimension_scores as dim
from services.job_market import build_market
from services.match_analyzer import compute_match_score
from services.match_contract import salary_range_k
from services.match_engine import has_skill_overlap, calc_skill_match_detailed
from services.resume_profile import split_skills
from services.skill_claims import split_labels


class EvidenceTests(unittest.TestCase):
    def assert_matching(self, actual, sought, supported):
        market = build_market([(10, [sought])])
        fit = compute_match_score({'skills': [actual]}, {'skills': [sought]})
        self.assertEqual(market.candidates([actual]), [10] if supported else [])
        self.assertEqual(has_skill_overlap(sought, actual), supported)
        self.assertEqual(bool(fit['skills']['have']), supported)
        self.assertEqual(fit['dims']['skill']['score'], 100 if supported else 0)
        self.assertEqual(calc_skill_match_detailed(sought, actual)['match_ratio'], int(supported))
        return fit

    def test_search_boundaries_preserve_adjacent_text(self):
        import re
        from services.skill_claims import technology_pattern, technology_words
        for term, matches, excluded in [
            ('Java', ['Java', 'Java17', 'Java开发', 'Java/JS'], ['JavaScript', '4Java', 'xJava']),
            ('C', ['C语言', 'C/C++'], ['C++', 'C#', 'ObjectiveC']),
            ('JS', ['JS', 'JS/TS'], ['Node.js', 'JSX']),
            ('C++', ['C++17', '掌握 c++'], ['C', 'C+++']),
            ('Python', ['Python3.12', 'Py'], ['xPython', 'Pythonic']),
        ]:
            token = re.compile(technology_pattern(technology_words(term)))
            for text in matches:
                self.assertIsNotNone(token.search(text), (term, text))
            for text in excluded:
                self.assertIsNone(token.search(text), (term, text))

    def test_broad_terms_do_not_authorize_exposure(self):
        for a, b in [('React', 'React Native'), ('Java', 'JavaScript'), ('SQL', 'NoSQL'),
                     ('Java', 'JavaEE'), ('Docker', 'Docker Compose'), ('Go', 'Gin'),
                     ('C', 'C++'), ('Pinecone', 'Milvus'), ('K8s', 'Docker'),
                     ('CSS', 'SCSS'), ('ORM', 'Hibernate'), ('MyBatis', 'MyBatis-Plus')]:
            for source, target in [(a, b), (b, a)]:
                with self.subTest(source=source, target=target):
                    self.assert_matching(source, target, False)

    def test_translated_skill_names_are_evidence_not_adjacent_work(self):
        for cn, en in [('特征工程', 'Feature Engineering'), ('接口测试', 'API Testing'),
                       ('用户研究', 'User Research'), ('查询优化', 'Query Optimization'),
                       ('负载均衡', 'Load Balancing'), ('Shell脚本', 'Shell Scripting')]:
            self.assert_matching(cn, en, True)
            self.assert_matching(en, cn, True)
        for a, b in [('系统设计', 'System Testing'), ('用户研究', 'Data Analysis'),
                     ('单元测试', 'Test Automation'), ('高并发', 'High Availability')]:
            self.assert_matching(a, b, False)

    def test_version_is_a_directional_claim(self):
        for a, b in [('Vue 3', 'Vue'), ('Python 3.11', 'Python3'), ('K8s', 'Kubernetes'),
                     ('Py3.11', 'Python'), ('JS', 'JavaScript'), ('C++17', 'cpp'),
                     ('React.js', 'React'), ('NodeJS', 'Node.js'), ('Go', 'Golang')]:
            with self.subTest(a=a, b=b):
                fit = self.assert_matching(a, b, True)
                self.assertEqual(fit['skills']['have'][0]['matched_as'], a)
                self.assertIsNone(fit['skills']['have'][0]['matched_in_text'])
        for a, b in [('Vue2', 'Vue3'), ('Python', 'Python 3.12'), ('Java', 'JDK17'),
                     ('Python 3.12', 'Python 3.11')]:
            with self.subTest(a=a, b=b):
                miss = self.assert_matching(a, b, False)['skills']['miss'][0]
                self.assertTrue(miss['check_version'])
                self.assertEqual(miss['related_as'], a)
                self.assertEqual(miss['learning_name'], b)

    def test_alias_duplicates_and_permutations_cannot_change_priority(self):
        results = [compute_match_score({'skills': ['Go', 'go']}, {'skills': list(xs)})
                   for xs in permutations(['Go', 'Golang', 'JS', 'SQL'])]
        self.assertEqual({r['dims']['skill']['score'] for r in results}, {33})
        self.assertEqual(len({r['overall'] for r in results}), 1)
        self.assertEqual({item['priority'] for r in results for item in r['skills']['miss']}, {'low'})
        self.assertFalse(any(item['is_core'] for r in results for item in r['skills']['have']))

    def test_version_only_hits_cannot_starve_the_shortlist(self):
        rows = [(i, ['Python', 'Python 2']) for i in range(90)]
        market = build_market(rows + [(100, ['Python 2', 'SQL']), (101, ['SQL', 'Python 3'])])
        self.assertEqual(market.candidates(['Python 3', 'SQL'], 2), [101, 100])
        self.assertEqual(market.candidates(['Python 3']), [101])
        self.assertEqual(market.candidates(['Python']), [])
        self.assertEqual(market.popularity['python'], 1)

    def test_resume_section_legacy_string_does_not_become_single_letters(self):
        from routers.resume_center import _flatten_resume_skills
        project = {'items': [{'technologies': 'Git/CI/CD，Docker'}]}
        sections = {'projects': project, 'skills': {'categories': [{'skills': [None, '']}]}}
        self.assertEqual(_flatten_resume_skills(sections), ['Git', 'CI/CD', 'Docker'])
        sections['skills']['categories'].append({'skills': ['Go', 'Go']})
        self.assertEqual(_flatten_resume_skills(sections), ['Go'])

    def test_structured_labels_are_not_free_text(self):
        from services.match_analyzer import extract_profile_features
        labels = ['A/B Testing', 'IDS/IPS', 'Research/Development', 'X|Y']
        self.assertEqual(extract_profile_features(labels)['skills'], labels)
        self.assertEqual(split_skills(labels), labels)
        self.assertEqual(split_labels('A/B Testing、IDS/IPS'), labels[:2])
        self.assertFalse(has_skill_overlap('IPS', 'IDS/IPS'))

    def test_compound_skills_survive_delimited_fields(self):
        raw = ' Git / CI / CD/Docker，  TCP/IP｜C++/C#\nPL/SQL'
        expected = ['Git', 'CI/CD', 'Docker', 'TCP/IP', 'C++', 'C#', 'PL/SQL']
        self.assertEqual(split_labels(raw), expected)
        self.assertEqual(split_skills(raw), expected)
        self.assertTrue(has_skill_overlap('CI/CD', raw))
        self.assertFalse(has_skill_overlap('CD', raw))


class DimensionTests(unittest.TestCase):
    def test_experience_months_thresholds_and_missing_info(self):
        self.assertEqual(dim.parse_years_mid('应届毕业生'), 0)
        self.assertEqual(dim.parse_years_mid('3年6个月'), 3.5)
        self.assertEqual(dim.parse_jd_exp_range('至少三年'), (3, None))
        self.assertEqual(dim.parse_years_mid('一年半'), 1.5)
        self.assertEqual(dim.parse_jd_exp_range('6个月到1年'), (.5, 1))
        self.assertEqual(dim.parse_jd_exp_range('十至十二年'), (10, 12))
        self.assertEqual(dim.parse_jd_exp_range('六个月以内'), (0, .5))
        for missing in ['-1年', '2026年', '不详', '']:
            self.assertIsNone(dim.parse_years_mid(missing))
            self.assertEqual(dim.calc_experience_score(3, missing), 50)
        self.assertEqual(dim.calc_education_score(None, '本科'), 60)
        self.assertEqual(dim.calc_education_score('本科', '未填写'), 60)
        self.assertEqual(dim.calc_education_score('本科', '学历不限'), 80)
        fit = compute_match_score({'skills': ['Go'], 'experience_years': 1 / 12},
                                 {'skills': ['Go'], 'experience': '1年以上'})
        self.assertIn('少 11 个月', fit['summary'])

    def test_salary_comparisons_never_mix_periods(self):
        for raw in ['1.5万-25K', '15,000-25,000元/月', '月薪15-25k·14薪', '15至25千']:
            self.assertEqual(salary_range_k(raw), (15, 25))
        for raw in ['保密', '15-25万/年', '100-200元/天', '150元/时', '15k以上', '-10k', '25K-15K']:
            self.assertEqual(salary_range_k(raw), (0, 0))
            self.assertIsNone(dim.build_salary_comparison(15, 30, raw))
        self.assertEqual(dim.calc_salary_score(18, 18, '15K-20K'), 100)
        self.assertEqual(dim.build_salary_comparison(18, 20, '15K-18K')['common'], [18, 18])
        self.assertIsNone(dim.build_salary_comparison(18, 20, '15-17万/年'))
        self.assertEqual(dim.build_salary_comparison(18, 20, '15K-17K')['distance'], 1)


if __name__ == '__main__':
    unittest.main()
