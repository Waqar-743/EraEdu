import express from 'express';
import multer from 'multer';
import { register, login, forgotPassword, resetPassword, changePassword, getCurrentUser, updateProfile, switchRole, verifyStudentEmailOtp, logout } from '../controllers/authController';
import { uploadProfilePicture, uploadRegistrationPicture } from '../controllers/profilePictureController';
import { protect } from '../middleware/auth';
import { validateBody } from '../middleware/validate';
import { z } from 'zod';
import rateLimit from 'express-rate-limit';

const loginSchema = z.object({ email: z.string().trim().email().max(254), password: z.string().min(1).max(128) });
const forgotPasswordSchema = z.object({ email: z.string().trim().email().max(254) });
const resetPasswordSchema = z.object({ token: z.string().min(1).max(512), password: z.string().min(8).max(128) });
const changePasswordSchema = z.object({
  currentPassword: z.string().min(1).max(128),
  newPassword: z.string().min(8).max(128)
    .regex(/[a-z]/, 'Password must contain a lowercase letter')
    .regex(/[A-Z]/, 'Password must contain an uppercase letter')
    .regex(/\d/, 'Password must contain a number'),
});
const studentOtpSchema = z.object({ tempToken: z.string().min(1).max(2048), code: z.string().regex(/^\d{6}$/, 'Enter the six-digit code from your email.') });
const registerSchema = z.object({
  name: z.string().trim().min(2).max(80),
  email: z.string().trim().email().max(254),
  password: z.string().min(8).max(128)
    .regex(/[a-z]/, 'Password must contain a lowercase letter')
    .regex(/[A-Z]/, 'Password must contain an uppercase letter')
    .regex(/\d/, 'Password must contain a number'),
  confirmPassword: z.string().max(128).optional(),
  role: z.enum(['student', 'teacher']).default('student'),
  profilePictureBase64: z.string().max(8_000_000).optional(),
  faceEncoding: z.array(z.number().finite()).max(512).optional(),
}).refine((data) => !data.confirmPassword || data.password === data.confirmPassword, {
  message: 'Passwords do not match',
  path: ['confirmPassword'],
});

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024 }, // 5MB
  fileFilter: (_req, file, cb) => {
    if (['image/jpeg', 'image/png', 'image/jpg'].includes(file.mimetype)) {
      cb(null, true);
    } else {
      cb(new Error('Only JPG and PNG images are allowed'));
    }
  },
});

const router = express.Router();

// Key failed logins by (IP + email) and skip successful sign-ins so a 60–100
// student classroom sharing a campus NAT IP is never locked out, while still
// stopping credential-stuffing attacks against any single account.
const loginAccountLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 15,
  skipSuccessfulRequests: true,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => {
    const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    return `${req.ip || 'unknown'}:${email || 'unknown'}`;
  },
  message: { success: false, error: { message: 'Too many failed login attempts for this account. Please try again in 15 minutes.' } },
});

// High per-IP ceiling protects against volumetric abuse without blocking a
// full classroom logging in together behind one university NAT gateway.
const loginCampusIpLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 250,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, error: { message: 'Too many login requests from this network. Please wait a few minutes and try again.' } },
});

// Runs AFTER validateBody so typos/invalid payloads return 400 and never burn
// registration quota for other students on the same campus Wi-Fi.
const registrationLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 100,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, error: { message: 'Too many registration attempts from this network. Please try again later.' } },
});

const changePasswordLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 10,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => req.user!._id,
  message: { success: false, error: { message: 'Too many password change attempts. Please try again in 15 minutes.' } },
});

// Public routes (validate input before rate limiting)
router.post('/register', validateBody(registerSchema), registrationLimiter, register);
router.post('/login', loginCampusIpLimiter, validateBody(loginSchema), loginAccountLimiter, login);
router.post('/forgot-password', validateBody(forgotPasswordSchema), forgotPassword);
router.post('/reset-password', validateBody(resetPasswordSchema), resetPassword);
router.post('/validate-picture', registrationLimiter, upload.single('profilePicture'), uploadRegistrationPicture);
router.post('/verify-student-otp', validateBody(studentOtpSchema), verifyStudentEmailOtp);
router.post('/logout', logout);

// Protected routes
router.get('/me', protect, getCurrentUser);
router.put('/profile', protect, updateProfile);
router.put('/change-password', protect, changePasswordLimiter, validateBody(changePasswordSchema), changePassword);
router.put('/switch-role', protect, switchRole);
router.post('/upload-profile-picture', protect, upload.single('profilePicture'), uploadProfilePicture);

export default router;
