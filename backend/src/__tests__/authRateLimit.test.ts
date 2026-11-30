process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'isolated-auth-rate-limit-secret-minimum-32-chars';
process.env.SUPABASE_URL = 'https://placeholder.supabase.co';
process.env.SUPABASE_KEY = 'placeholder-key';

import express from 'express';
import request from 'supertest';
import { authorize } from '../middleware/auth';

jest.mock('../controllers/authController', () => ({
  register: (_req: any, res: any) => res.status(201).json({ success: true }),
  login: (req: any, res: any) => {
    if (req.body.password === 'WrongPass1!') {
      res.status(401).json({ success: false, error: { message: 'Invalid credentials' } });
      return;
    }
    res.status(200).json({ success: true });
  },
  forgotPassword: (_req: any, res: any) => res.status(200).json({ success: true }),
  resetPassword: (_req: any, res: any) => res.status(200).json({ success: true }),
  changePassword: (_req: any, res: any) => res.status(200).json({ success: true }),
  getCurrentUser: (_req: any, res: any) => res.status(200).json({ success: true }),
  updateProfile: (_req: any, res: any) => res.status(200).json({ success: true }),
  switchRole: (_req: any, res: any) => res.status(200).json({ success: true }),
  verifyStudentEmailOtp: (_req: any, res: any) => res.status(200).json({ success: true }),
  logout: (_req: any, res: any) => res.status(200).json({ success: true }),
}));

jest.mock('../controllers/profilePictureController', () => ({
  uploadProfilePicture: (_req: any, res: any) => res.status(200).json({ success: true }),
  uploadRegistrationPicture: (_req: any, res: any) => res.status(200).json({ success: true }),
}));

import authRoutes from '../routes/auth';

const app = express();
app.use(express.json());
app.use('/api/auth', authRoutes);
app.get('/api/admin-only', (req: any, _res, next) => {
  req.user = { _id: 'teacher-1', role: 'teacher' };
  next();
}, authorize('admin'), (_req, res) => res.status(200).json({ ok: true }));

describe('Campus-safe auth rate limiting and role messaging', () => {
  it('allows 30 distinct students on the same campus IP to log in without hitting 429', async () => {
    for (let i = 1; i <= 30; i += 1) {
      const res = await request(app)
        .post('/api/auth/login')
        .send({ email: `student${i}@nutech.edu.pk`, password: 'ValidPassword1!' });
      expect(res.status).toBe(200);
    }
  });

  it('rate-limits repeated failed logins for one account without blocking another student on the same IP', async () => {
    for (let i = 0; i < 15; i += 1) {
      const res = await request(app)
        .post('/api/auth/login')
        .send({ email: 'locked@nutech.edu.pk', password: 'WrongPass1!' });
      expect(res.status).toBe(401);
    }
    const blocked = await request(app)
      .post('/api/auth/login')
      .send({ email: 'locked@nutech.edu.pk', password: 'WrongPass1!' });
    expect(blocked.status).toBe(429);

    const otherStudent = await request(app)
      .post('/api/auth/login')
      .send({ email: 'other.student@nutech.edu.pk', password: 'ValidPassword1!' });
    expect(otherStudent.status).toBe(200);
  });

  it('validates registration payloads BEFORE consuming registration rate-limit quota', async () => {
    for (let i = 0; i < 5; i += 1) {
      const bad = await request(app)
        .post('/api/auth/register')
        .send({ name: 'A', email: 'not-an-email', password: 'weak' });
      expect(bad.status).toBe(400);
      expect(bad.headers['ratelimit-remaining']).toBeUndefined();
    }
  });

  it('uses grammatically correct article in admin role rejection message', async () => {
    const res = await request(app).get('/api/admin-only');
    expect(res.status).toBe(403);
    expect(res.body.message).toContain('requires an admin account');
  });
});
