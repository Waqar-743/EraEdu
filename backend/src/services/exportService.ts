import { supabase } from '../config/supabase';
import { buildXlsxWorkbookFromSheets, type XlsxCellValue } from '../utils/xlsxBuilder';
import {
  answersForReview,
  isShortAnswerQuizQuestion,
  reviewQuizForAttempt,
  summarizeAttemptScoring,
  totalQuestionPoints,
} from './quizService';

export interface MarkRow {
  serialNumber: number;
  studentName: string;
  studentEmail: string;
  courseTitle: string;
  quizTitle: string;
  accessCode: string;
  mcqMarks: number | string;
  shortQuestionMarks: number | string;
  marksObtained: number;
  totalMarks: number;
  percentage: number;
  gradingStatus: 'Graded' | 'Auto-Graded' | 'Pending Review';
  violations: number;
  submittedAt: string;
  teacherFeedback: string;
}

export interface MarksExportSummary {
  scope: 'quiz' | 'course';
  title: string;
  courseTitle: string;
  accessCode?: string;
  totalQuestions?: number;
  mcqCount?: number;
  shortAnswerCount?: number;
  totalMarks?: number;
  quizCount?: number;
}

export interface MarksExportResult {
  scope: 'quiz' | 'course';
  title: string;
  courseTitle: string;
  quizId?: string;
  courseId?: string | null;
  summary: MarksExportSummary;
  rows: MarkRow[];
}

export const EXPORT_HEADERS = [
  'Sr. No.',
  'Student Name',
  'Student Email',
  'Course',
  'Quiz Title',
  'Access Code',
  'MCQ Marks',
  'Short Question Marks',
  'Marks Obtained',
  'Total Marks',
  'Percentage (%)',
  'Grading Status',
  'Violations',
  'Submitted At',
  'Teacher Feedback',
];

function exportError(message: string, statusCode: number): Error {
  return Object.assign(new Error(message), { statusCode });
}

export function slugifyFilename(title: string, fallback = 'marks'): string {
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 60);
  return slug || fallback;
}

function formatSubmittedTimestamp(value: unknown): string {
  if (!value) return 'N/A';
  const date = new Date(String(value));
  if (Number.isNaN(date.getTime())) return 'N/A';
  return `${date.toISOString().slice(0, 10)} ${date.toISOString().slice(11, 16)}`;
}

async function buildRowsForQuizzes(
  quizzes: any[],
  courseTitleById: Map<string, string>,
): Promise<MarkRow[]> {
  if (!quizzes.length) return [];

  const quizIds = quizzes.map((q) => q.id);
  const quizMap = new Map(quizzes.map((q) => [q.id, q]));

  const { data: attempts, error: attemptsError } = await supabase
    .from('quiz_attempts')
    .select('*')
    .in('quiz_id', quizIds)
    .eq('status', 'completed')
    .order('completed_at', { ascending: false });

  if (attemptsError) {
    throw exportError('Unable to load student submissions for export. Please retry.', 503);
  }
  if (!attempts || attempts.length === 0) return [];

  const userIds = [...new Set(attempts.map((a: any) => a.user_id).filter((id: unknown) => typeof id === 'string' && id.trim()))];
  const { data: users, error: usersError } = userIds.length
    ? await supabase
        .from('users')
        .select('id, name, email')
        .in('id', userIds)
    : { data: [], error: null };

  if (usersError) {
    throw exportError('Unable to load student details for export. Please retry.', 503);
  }

  const attemptIds = attempts.map((a: any) => a.id).filter(Boolean);
  const { data: violations } = attemptIds.length
    ? await supabase
        .from('cheating_violations')
        .select('quiz_attempt_id')
        .in('quiz_attempt_id', attemptIds)
    : { data: [] };

  const violationCountByAttempt = new Map<string, number>();
  for (const row of violations || []) {
    const key = (row as any).quiz_attempt_id;
    if (key) violationCountByAttempt.set(key, (violationCountByAttempt.get(key) || 0) + 1);
  }

  const userMap = new Map((users || []).map((u: any) => [u.id, u]));

  const unsortedRows = attempts.map((attempt: any) => {
    const user = userMap.get(attempt.user_id) || { name: 'Unknown', email: '' };
    const liveQuiz = quizMap.get(attempt.quiz_id);
    const reviewQuiz = reviewQuizForAttempt(attempt, liveQuiz);
    const questions = Array.isArray(reviewQuiz?.questions) ? reviewQuiz.questions : [];
    const reviewAnswers = reviewQuiz ? answersForReview(attempt, reviewQuiz) : [];
    const scoring = summarizeAttemptScoring(questions, reviewAnswers, attempt);

    const totalMarks = Number(attempt.max_score) || scoring.totalMaxScore || 0;
    const hasTeacherGrade = typeof attempt.teacher_grade === 'number' && Number.isFinite(attempt.teacher_grade);

    let marksObtained: number;
    let percentage: number;
    let shortQuestionMarks: number | string;
    let gradingStatus: MarkRow['gradingStatus'];

    if (hasTeacherGrade) {
      percentage = Math.round(attempt.teacher_grade * 10) / 10;
      if (scoring.hasShortAnswers && scoring.shortAnswerScore !== null) {
        marksObtained = Math.round((scoring.mcqScore + scoring.shortAnswerScore) * 100) / 100;
        shortQuestionMarks = scoring.shortAnswerScore;
      } else {
        marksObtained = totalMarks > 0
          ? Math.round((attempt.teacher_grade / 100) * totalMarks * 100) / 100
          : percentage;
        shortQuestionMarks = scoring.hasShortAnswers
          ? Math.max(0, Math.round((marksObtained - scoring.mcqScore) * 100) / 100)
          : 'N/A';
      }
      gradingStatus = 'Graded';
    } else if (!scoring.hasShortAnswers) {
      const mcqMarksEarned = questions.length > 0 ? scoring.mcqScore : (Number(attempt.score) || 0);
      marksObtained = mcqMarksEarned;
      percentage = totalMarks > 0 ? Math.round((mcqMarksEarned / totalMarks) * 100 * 10) / 10 : 0;
      shortQuestionMarks = 'N/A';
      gradingStatus = 'Auto-Graded';
    } else {
      marksObtained = scoring.mcqScore;
      percentage = totalMarks > 0 ? Math.round((scoring.mcqScore / totalMarks) * 100 * 10) / 10 : 0;
      shortQuestionMarks = 'Pending';
      gradingStatus = 'Pending Review';
    }

    const mcqMarks: number | string = scoring.mcqCount > 0 || questions.length === 0
      ? (questions.length > 0 ? scoring.mcqScore : (Number(attempt.score) || 0))
      : 'N/A';

    const courseId = liveQuiz?.course_id || null;
    const courseTitle = courseId ? (courseTitleById.get(courseId) || 'General') : 'General';
    const violationCount = violationCountByAttempt.has(attempt.id)
      ? (violationCountByAttempt.get(attempt.id) || 0)
      : (Number(attempt.violation_count) || 0);

    return {
      studentName: user.name || 'Unknown',
      studentEmail: user.email || '',
      courseTitle,
      quizTitle: reviewQuiz?.title || liveQuiz?.title || 'Unknown Exam',
      accessCode: liveQuiz?.access_code || '',
      mcqMarks,
      shortQuestionMarks,
      marksObtained,
      totalMarks,
      percentage,
      gradingStatus,
      violations: violationCount,
      submittedAt: formatSubmittedTimestamp(attempt.completed_at),
      teacherFeedback: typeof attempt.teacher_feedback === 'string' ? attempt.teacher_feedback.trim() : '',
    };
  });

  unsortedRows.sort((a, b) => {
    const byQuiz = a.quizTitle.localeCompare(b.quizTitle);
    if (byQuiz !== 0) return byQuiz;
    return a.studentName.localeCompare(b.studentName);
  });

  return unsortedRows.map((row, index) => ({
    serialNumber: index + 1,
    ...row,
  }));
}

export const exportService = {
  async getQuizMarksData(
    teacherId: string,
    quizId: string,
    requesterRole: string = 'teacher',
    expectedCourseId?: string,
  ): Promise<MarksExportResult> {
    const trimmedQuizId = typeof quizId === 'string' ? quizId.trim() : '';
    if (!trimmedQuizId) {
      throw exportError('Select a quiz to export marks.', 400);
    }

    const { data: quiz, error: quizError } = await supabase
      .from('teacher_quizzes')
      .select('id, title, teacher_id, course_id, access_code, questions')
      .eq('id', trimmedQuizId)
      .single();

    if (quizError && quizError.code !== 'PGRST116') {
      throw exportError('Unable to load the selected quiz. Please retry.', 503);
    }
    if (!quiz) {
      throw exportError('Quiz not found', 404);
    }
    if (requesterRole !== 'admin' && quiz.teacher_id !== teacherId) {
      throw exportError('You can only export marks for your own quizzes', 403);
    }
    if (expectedCourseId && quiz.course_id !== expectedCourseId) {
      throw exportError('Selected quiz does not belong to the selected course', 400);
    }

    let courseTitle = 'General';
    const courseTitleById = new Map<string, string>();
    if (quiz.course_id) {
      const { data: course } = await supabase
        .from('courses')
        .select('id, title')
        .eq('id', quiz.course_id)
        .single();
      if (course?.title) {
        courseTitle = course.title;
        courseTitleById.set(course.id, course.title);
      }
    }

    const questions = Array.isArray(quiz.questions) ? quiz.questions : [];
    const shortAnswerCount = questions.filter((q: any) => isShortAnswerQuizQuestion(q)).length;
    const mcqCount = questions.length - shortAnswerCount;
    const rows = await buildRowsForQuizzes([quiz], courseTitleById);

    return {
      scope: 'quiz',
      title: quiz.title,
      courseTitle,
      quizId: quiz.id,
      courseId: quiz.course_id || null,
      summary: {
        scope: 'quiz',
        title: quiz.title,
        courseTitle,
        accessCode: quiz.access_code || '',
        totalQuestions: questions.length,
        mcqCount,
        shortAnswerCount,
        totalMarks: totalQuestionPoints(questions),
      },
      rows,
    };
  },

  async getCourseMarksData(
    teacherId: string,
    courseId: string,
    requesterRole: string = 'teacher',
  ): Promise<MarksExportResult> {
    const trimmedCourseId = typeof courseId === 'string' ? courseId.trim() : '';
    if (!trimmedCourseId) {
      throw exportError('Select a quiz or course to export marks.', 400);
    }

    const { data: course, error: courseError } = await supabase
      .from('courses')
      .select('id, title, created_by')
      .eq('id', trimmedCourseId)
      .single();

    if (courseError && courseError.code !== 'PGRST116') {
      throw exportError('Unable to verify the selected course. Please retry.', 503);
    }
    if (!course) {
      throw exportError('Course not found', 404);
    }
    if (requesterRole !== 'admin' && course.created_by !== teacherId) {
      throw exportError('You can only export marks for your own courses', 403);
    }

    let quizQuery = supabase
      .from('teacher_quizzes')
      .select('id, title, teacher_id, course_id, access_code, questions')
      .eq('course_id', trimmedCourseId);
    if (requesterRole !== 'admin') {
      quizQuery = quizQuery.eq('teacher_id', teacherId);
    }

    const { data: quizzes, error: quizError } = await quizQuery;
    if (quizError) {
      throw exportError('Unable to load course exams for export. Please retry.', 503);
    }

    const courseTitleById = new Map<string, string>([[course.id, course.title]]);
    const rows = await buildRowsForQuizzes(quizzes || [], courseTitleById);

    return {
      scope: 'course',
      title: course.title,
      courseTitle: course.title,
      courseId: course.id,
      summary: {
        scope: 'course',
        title: course.title,
        courseTitle: course.title,
        quizCount: (quizzes || []).length,
      },
      rows,
    };
  },

  async getTeacherMarksData(
    teacherId: string,
    options: { quizId?: string; courseId?: string; requesterRole?: string },
  ): Promise<MarksExportResult> {
    const role = options.requesterRole || 'teacher';
    const quizId = typeof options.quizId === 'string' ? options.quizId.trim() : '';
    const courseId = typeof options.courseId === 'string' ? options.courseId.trim() : '';

    if (quizId) {
      return this.getQuizMarksData(teacherId, quizId, role, courseId || undefined);
    }
    if (courseId) {
      return this.getCourseMarksData(teacherId, courseId, role);
    }
    throw exportError('Select a quiz or course to export marks.', 400);
  },

  generateCSV(rows: MarkRow[]): string {
    const escapeCsvField = (field: string | number) => {
      const str = String(field);
      const neutralized = /^[=+\-@\t\r]/.test(str) ? `'${str}` : str;
      if (neutralized.includes(',') || neutralized.includes('"') || neutralized.includes('\n') || neutralized.includes('\r')) {
        return `"${neutralized.replace(/"/g, '""')}"`;
      }
      return neutralized;
    };

    const csvLines = [EXPORT_HEADERS.join(',')];

    for (const row of rows) {
      csvLines.push([
        row.serialNumber,
        escapeCsvField(row.studentName),
        escapeCsvField(row.studentEmail),
        escapeCsvField(row.courseTitle),
        escapeCsvField(row.quizTitle),
        escapeCsvField(row.accessCode),
        escapeCsvField(row.mcqMarks),
        escapeCsvField(row.shortQuestionMarks),
        row.marksObtained,
        row.totalMarks,
        row.percentage,
        escapeCsvField(row.gradingStatus),
        row.violations,
        escapeCsvField(row.submittedAt),
        escapeCsvField(row.teacherFeedback),
      ].join(','));
    }

    return csvLines.join('\n');
  },

  generateXLSX(exportData: MarksExportResult): Buffer {
    const { rows, summary, title } = exportData;
    const dataRows: XlsxCellValue[][] = rows.map((row) => [
      row.serialNumber,
      row.studentName,
      row.studentEmail,
      row.courseTitle,
      row.quizTitle,
      row.accessCode,
      row.mcqMarks,
      row.shortQuestionMarks,
      row.marksObtained,
      row.totalMarks,
      row.percentage,
      row.gradingStatus,
      row.violations,
      row.submittedAt,
      row.teacherFeedback,
    ]);

    const gradedRows = rows.filter((row) => row.gradingStatus !== 'Pending Review');
    const pendingCount = rows.length - gradedRows.length;
    const avgMarks = gradedRows.length > 0
      ? Math.round((gradedRows.reduce((sum, r) => sum + r.marksObtained, 0) / gradedRows.length) * 100) / 100
      : 0;
    const avgPct = gradedRows.length > 0
      ? Math.round((gradedRows.reduce((sum, r) => sum + r.percentage, 0) / gradedRows.length) * 10) / 10
      : 0;
    const highestPct = gradedRows.length > 0 ? Math.max(...gradedRows.map((r) => r.percentage)) : 0;
    const lowestPct = gradedRows.length > 0 ? Math.min(...gradedRows.map((r) => r.percentage)) : 0;
    const passCount = gradedRows.filter((r) => r.percentage >= 60).length;
    const passRate = gradedRows.length > 0 ? Math.round((passCount / gradedRows.length) * 100 * 10) / 10 : 0;

    const summaryRows: XlsxCellValue[][] = [
      [summary.scope === 'quiz' ? 'Quiz Title' : 'Course Title', summary.title],
      ['Course', summary.courseTitle],
      ...(summary.scope === 'quiz'
        ? [
            ['Access Code', summary.accessCode || 'N/A'],
            ['Total Questions', summary.totalQuestions ?? 0],
            ['MCQ Questions', summary.mcqCount ?? 0],
            ['Short Questions', summary.shortAnswerCount ?? 0],
            ['Total Marks', summary.totalMarks ?? 0],
          ]
        : [['Total Quizzes', summary.quizCount ?? 0]]),
      ['Total Submissions', rows.length],
      ['Graded / Auto-Graded', gradedRows.length],
      ['Pending Manual Review', pendingCount],
      ['Average Marks (Graded)', gradedRows.length > 0 ? avgMarks : 'Pending'],
      ['Average Percentage (%)', gradedRows.length > 0 ? avgPct : 'Pending'],
      ['Highest Percentage (%)', gradedRows.length > 0 ? highestPct : 'Pending'],
      ['Lowest Percentage (%)', gradedRows.length > 0 ? lowestPct : 'Pending'],
      ['Pass Rate (>= 60%)', gradedRows.length > 0 ? `${passRate}%` : 'Pending'],
      ['Exported On', new Date().toISOString().split('T')[0]],
    ];

    return buildXlsxWorkbookFromSheets([
      {
        name: title,
        headers: EXPORT_HEADERS,
        rows: dataRows,
      },
      {
        name: 'Summary',
        headers: ['Metric', 'Value'],
        rows: summaryRows,
      },
    ]);
  },
};
