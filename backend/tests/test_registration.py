"""Registration and separate identities through the real HTTP entry point, offline only."""
from datetime import datetime, timedelta, timezone
from unittest import TestCase
from unittest.mock import patch
from uuid import uuid4

from test_all_api_auth import client, database as db
from routers import auth


class Registration(TestCase):
    def setUp(self):
        self.email = f'{uuid4().hex}@example.org'
        self.body = {'account': self.email, 'password': 'ExamplePass123', 'code': '123456'}

    def put_code(self, minutes=1):
        with db.get_session() as s:
            s.add(db.VerifyCode(target=self.email, code=self.body['code'],
                                created_at=datetime.now(timezone.utc) - timedelta(minutes=minutes)))
            s.commit()

    def register(self, **changes):
        return client.post('/api/auth/register', json={**self.body, **changes})

    def test_success_enters_the_correct_workspace_and_consumes_code_once(self):
        self.put_code()
        data = self.register().json()['data']
        self.assertEqual(data['role'], 'jobseeker')
        self.assertNotIn('password', data)
        profile = client.get('/api/auth/profile', headers={'Authorization': 'Bearer ' + data['token']})
        self.assertEqual(profile.status_code, 200)
        self.assertEqual(profile.json()['data']['email'], self.email)
        self.assertEqual(self.register(role='enterprise').status_code, 400)
        with db.get_session() as s:
            self.assertEqual(s.query(db.VerifyCode).filter_by(target=self.email).count(), 0)

    def test_expiry_role_email_and_password_validation(self):
        self.put_code(minutes=11)
        self.assertEqual(self.register().status_code, 400)
        self.put_code()
        for changes in ({'role': 'admin'}, {'role': 'other'}, {'password': 'Aa1' + '密' * 24},
                        {'password': 'short'}, {'code': ''}, {'code': '000000'}):
            self.assertEqual(self.register(**changes).status_code, 400)
        with patch.object(auth, 'send_email') as send:
            for address in ['13800000000', 'a@b', 'test@a.com,other@b.com', 'one@x.com\ntwo@y.com']:
                self.assertEqual(client.post('/api/auth/send-code', json={'account': address}).status_code, 400)
            send.assert_not_called()
        self.assertEqual(self.register().status_code, 200)

    def test_same_email_two_roles_and_admin_isolation(self):
        for role in ('jobseeker', 'enterprise'):
            self.put_code()
            self.assertEqual(self.register(role=role).json()['data']['role'], role)
        for role in ('jobseeker', 'enterprise'):
            login = client.post('/api/auth/login', json={**self.body, 'role': role})
            self.assertEqual(login.json()['data']['role'], role)
        self.assertEqual(client.post('/api/auth/login', json={**self.body, 'role':'admin'}).status_code, 400)
        self.assertEqual(client.post('/api/auth/admin/login', json=self.body).status_code, 400)
        self.put_code()
        self.assertEqual(self.register().status_code, 400)
        with db.get_session() as s:
            self.assertEqual(s.query(db.VerifyCode).filter_by(target=self.email).count(), 1)
