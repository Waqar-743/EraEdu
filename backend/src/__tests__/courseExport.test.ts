process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'isolated-course-export-secret-minimum-32-characters';
process.env.SUPABASE_URL = 'https://placeholder.supabase.co';
process.env.SUPABASE_KEY = 'placeholder-key';

const mockFrom = jest.fn();
jest.mock('../config/supabase', () => ({ supabase: { from: mockFrom } }));

import express from 'express';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import zlib from 'zlib';
import analyticsRouter from '../routes/analytics';
import { errorHandler } from '../middleware/errorHandler';

function extractZipFiles(zipBuffer: Buffer): Map<string, string> {
  const files = new Map<string, string>();
  let offset = 0;
  while (offset + 30 <= zipBuffer.length && zipBuffer.readUInt32LE(offset) === 0x04034b50) {
    const compressionMethod = zipBuffer.readUInt16LE(offset + 8);
    const compressedSize = zipBuffer.readUInt32LE(offset + 18);
    const nameLen = zipBuffer.readUInt16LE(offset + 26);
    const extraLen = zipBuffer.readUInt16LE(offset + 28);
    const nameStart = offset + 30;
    const name = zipBuffer.subarray(nameStart, nameStart + nameLen).toString('utf8');
    const dataStart = nameStart + nameLen + extraLen;
    const rawData = zipBuffer.subarray(dataStart, dataStart + compressedSize);
    const content = compressionMethod === 8 ? zlib.inflateRawSync(rawData) : rawData;
    files.set(name, content.toString('utf8'));
    offset = dataStart + compressedSize;
  }
  return files;
}

const app = express();
app.use(express.json());
app.use('/api/analytics', analyticsRouter);
app.use(errorHandler);

const token = (id: string, role: string = 'teacher') =>
  `Bearer ${jwt.sign({ id, role }, process.env.JWT_SECRET!)}`;

const db: Record<string, any[]> = {
  users: [
    { id: 'teacher-1', role: 'teacher', is_suspended: false, name: 'Dr. Ali', email: 'ali@eraedu.test' },
    { id: 'teacher-2', role: 'teacher', is_suspended: false, name: 'Dr. Sara', email: 'sara@eraedu.test' },
    { id: 'student-1', role: 'student', is_suspended: false, name: 'Ayesha Khan', email: 'ayesha@eraedu.test' },
    { id: 'student-2', role: 'student', is_suspended: false, name: 'Bilal Ahmed', email: 'bilal@eraedu.test' },
  ],
  courses: [
    { id: 'course-ai', title: 'AI Theory', created_by: 'teacher-1' },
    { id: 'course-db', title: 'Database Systems', created_by: 'teacher-1' },
    { id: 'course-other', title: 'Foreign Course', created_by: 'teacher-2' },
  ],
  teacher_quizzes: [
    { id: 'quiz-ai-1', title: 'AI Midterm', course_id: 'course-ai', teacher_id: 'teacher-1' },
    { id: 'quiz-db-1', title: 'SQL Quiz 1', course_id: 'course-db', teacher_id: 'teacher-1' },
  ],
  quiz_attempts: [
    {
      id: 'att-1',
      quiz_id: 'quiz-ai-1',
      user_id: 'student-1',
      status: 'completed',
      score: 0,
      max_score: 10,
      total_questions: 5,
      teacher_marks: null,
      teacher_grade: null,
      completed_at: '2026-11-20T10:00:00.000Z',
    },
    {
      id: 'att-2',
      quiz_id: 'quiz-ai-1',
      user_id: 'student-2',
      status: 'completed',
      score: 0,
      max_score: 10,
      total_questions: 5,
      teacher_marks: 8.5,
      teacher_grade: 85,
      completed_at: '2026-11-21T10:00:00.000Z',
    },
    {
      id: 'att-3',
      quiz_id: 'quiz-db-1',
      user_id: 'student-1',
      status: 'completed',
      score: 0,
      max_score: 10,
      total_questions: 4,
      teacher_marks: null,
      teacher_grade: null,
      completed_at: '2026-11-22T10:00:00.000Z',
    },
  ],
};

beforeEach(() => {
  jest.spyOn(console, 'error').mockImplementation(() => {});
  mockFrom.mockReset();
  mockFrom.mockImplementation((table: string) => {
    const filters: Array<(row: any) => boolean> = [];
    const run = () => {
      const rows = (db[table] || []).filter((row) => filters.every((f) => f(row)));
      return { data: structuredClone(rows), error: null };
    };
    const query: any = {
      select: () => query,
      eq: (k: string, v: unknown) => { filters.push((r) => r[k] === v); return query; },
      in: (k: string, vals: unknown[]) => { filters.push((r) => vals.includes(r[k])); return query; },
      order: () => query,
      single: async () => {
        const res = run();
        if (!res.data[0]) return { data: null, error: { code: 'PGRST116', message: 'Not found' } };
        return { data: res.data[0], error: null };
      },
      maybeSingle: async () => {
        const res = run();
        return { data: res.data[0] || null, error: null };
      },
      then: (resolve: any, reject: any) => Promise.resolve(run()).then(resolve, reject),
    };
    return query;
  });
});

afterEach(() => jest.restoreAllMocks());

describe('per-course marks export', () => {
  it('rejects requests without a quizId or courseId so multiple courses are never mixed', async () => {
    const res = await request(app)
      .get('/api/analytics/teacher/export-marks')
      .set('Authorization', token('teacher-1'));

    expect(res.status).toBe(400);
    expect(res.body.error?.message || res.body.message).toMatch(/quiz or course/i);
  });

  it('rejects unsupported export formats', async () => {
    const res = await request(app)
      .get('/api/analytics/teacher/export-marks?courseId=course-ai&format=pdf')
      .set('Authorization', token('teacher-1'));

    expect(res.status).toBe(400);
  });

  it('denies exporting marks for another teacher’s course', async () => {
    const res = await request(app)
      .get('/api/analytics/teacher/export-marks?courseId=course-other&format=xlsx')
      .set('Authorization', token('teacher-1'));

    expect(res.status).toBe(403);
  });

  it('exports only the selected course in CSV format without mixing other courses or percentages', async () => {
    const res = await request(app)
      .get('/api/analytics/teacher/export-marks?courseId=course-ai&format=csv')
      .set('Authorization', token('teacher-1'));

    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/text\/csv/i);
    expect(res.headers['content-disposition']).toMatch(/ai_theory_marks_\d{4}-\d{2}-\d{2}\.csv/);
    expect(res.headers['x-export-row-count']).toBe('2');

    expect(res.text).toContain('1,Ayesha Khan,ayesha@eraedu.test,AI Theory,AI Midterm,,5,Pending,10,Pending Review,0,2026-11-20 10:00,');
    expect(res.text).toContain('2,Bilal Ahmed,bilal@eraedu.test,AI Theory,AI Midterm,,5,8.5,10,Graded,0,2026-11-21 10:00,');
    expect(res.text).not.toContain('Percentage');
    expect(res.text).not.toContain('Database Systems');
    expect(res.text).not.toContain('SQL Quiz 1');
  });

  it('exports a valid Excel (.xlsx) workbook scoped strictly to the selected course', async () => {
    const res = await request(app)
      .get('/api/analytics/teacher/export-marks?courseId=course-ai&format=xlsx')
      .set('Authorization', token('teacher-1'))
      .buffer(true)
      .parse((resStream, callback) => {
        const chunks: Buffer[] = [];
        resStream.on('data', (chunk: Buffer) => chunks.push(chunk));
        resStream.on('end', () => callback(null, Buffer.concat(chunks)));
      });

    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    expect(res.headers['content-disposition']).toMatch(/ai_theory_marks_\d{4}-\d{2}-\d{2}\.xlsx/);

    const zipBuffer = res.body as Buffer;
    expect(zipBuffer.subarray(0, 4).equals(Buffer.from([0x50, 0x4b, 0x03, 0x04]))).toBe(true);

    const files = extractZipFiles(zipBuffer);
    expect(files.has('[Content_Types].xml')).toBe(true);
    expect(files.has('xl/workbook.xml')).toBe(true);
    expect(files.has('xl/worksheets/sheet1.xml')).toBe(true);
    expect(files.get('xl/workbook.xml')).toContain('name="AI Theory"');

    const sheetXml = files.get('xl/worksheets/sheet1.xml')!;
    expect(sheetXml).toContain('AI Theory');
    expect(sheetXml).toContain('Ayesha Khan');
    expect(sheetXml).toContain('Bilal Ahmed');
    expect(sheetXml).toContain('AI Midterm');
    expect(sheetXml).toContain('<v>8.5</v>');
    expect(sheetXml).not.toContain('Percentage');
    expect(sheetXml).not.toContain('Database Systems');
    expect(sheetXml).not.toContain('SQL Quiz 1');
  });
});
