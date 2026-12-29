"""Account changes from the profile form and resume review, without external APIs."""
import tempfile
import unittest
from unittest.mock import patch
from test_all_api_auth import auth, client, database as db, header


class SelfProfile(unittest.TestCase):
    def setUp(self):
        with db.get_session() as session:
            self.uid = (session.query(db.Jobseeker.id).order_by(db.Jobseeker.id.desc()).first() or (0,))[0] + 1
            session.add(db.Jobseeker(id=self.uid, password='test', email=f'person{self.uid}@example.org'))
            session.commit()
        self.headers = header(uid=self.uid)

    def get(self):
        return client.get('/api/auth/profile', headers=self.headers).json()['data']

    def put(self, **changes):
        return client.put('/api/auth/profile', headers=self.headers, json=changes)

    def test_non_overlapping_and_concurrent_edits(self):
        self.assertEqual(self.get()['education'], '')
        self.assertEqual(self.put(city='兰州',expected_values={'city':''}).status_code, 200)
        self.assertEqual(self.put(education='大专',expected_values={'education':''}).status_code, 200)
        self.assertEqual(self.put(education='大专',expected_values={'education':''}).status_code, 200)
        denied = self.put(city='郑州',education='硕士',expected_values={'city':'','education':'大专'})
        self.assertEqual(denied.status_code, 409)
        self.assertEqual(denied.json()['fields'], ['city'])
        self.assertEqual(self.get()['city'], '兰州')
        self.assertEqual(self.get()['education'], '大专')
        self.assertEqual(self.get()['gender'], '')
        self.assertEqual(self.put(city='南京',expected_values={'city':'兰州'}).status_code, 200)
        self.assertEqual(self.get()['city'], '南京')

    def test_invalid_fields_cannot_erase_others(self):
        self.put(school='示例学校',age=21)
        for invalid in ({'age':-1},{'phone':'incorrect'},{'skills':'x'*501},{'bio':'x'*501}):
            self.assertEqual(self.put(school='',**invalid).status_code, 422)
        self.assertEqual(self.get()['age'], 21)
        self.assertEqual(self.get()['school'], '示例学校')
        self.assertTrue(self.put(age=None, expected_values={'age':21}).is_success)
        self.assertEqual(self.get()['age'], '')

    def test_phone_constraints(self):
        with db.get_session() as session:
            other = db.Jobseeker(password='test', phone='000000000' + str(self.uid))
            session.add(other)
            session.commit()
            phone, oid = other.phone, other.id
        self.assertEqual(self.put(phone=phone, city='拒绝写入').status_code, 409)
        self.assertEqual(self.get()['city'], '')
        self.assertTrue(self.put(phone='').is_success)
        self.assertEqual(client.put('/api/auth/profile', headers=header(uid=oid), json={'phone':''}).status_code,422)
        self.assertTrue(self.put(phone='+10000123').is_success)
        self.assertTrue(self.put(phone='').is_success)
        with db.get_session() as s:
            self.assertIsNone(s.get(db.Jobseeker,self.uid).phone)

    def test_preview_leaves_no_attachment_or_cached_input(self):
        from pathlib import Path
        with tempfile.TemporaryDirectory() as folder, patch.object(auth, 'UPLOAD_DIR',folder), \
             patch('services.resume_parser.parse_resume', return_value={'success':True,'data':{'skills':['Python']}}) as parse:
            response = client.post('/api/auth/resume-parse?keep=0', headers=self.headers,
                                   files={'file':('示例.txt',b'local sample')})
            self.assertEqual(response.json()['data'],{'skills':['Python']})
            self.assertFalse(parse.call_args.kwargs['use_ai'])
            self.assertFalse(Path(parse.call_args.args[0]).exists())
            self.assertFalse(list(Path(folder).iterdir()))

    def test_assisted_read_is_opt_in_for_upload_and_reparse(self):
        from pathlib import Path
        with tempfile.TemporaryDirectory() as folder, patch.object(auth, 'UPLOAD_DIR',folder), \
             patch('services.resume_parser.parse_resume', side_effect=lambda *a,**kw: {'success':True,'data':{'name':'示例'}}) as parse:
            (Path(folder) / 'resumes').mkdir()
            for ai in (False,True):
                params = {'use_ai':'true'} if ai else {}
                result = client.post('/api/auth/resume-parse', headers=self.headers,params=params,
                                     files={'file':('示例.txt',b'local sample')}).json()
                self.assertEqual(parse.call_args.kwargs['use_ai'], ai)
                key = result['data']['attachment']['path']
                client.post('/api/auth/resume-reparse',headers=self.headers,params={**params,'filename':key})
                self.assertEqual(parse.call_args.kwargs['use_ai'], ai)
                self.assertEqual(self.get()['real_name'],'')
