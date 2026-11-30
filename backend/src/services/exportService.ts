import { supabase } from '../config/supabase';
import { buildXlsxWorkbook } from '../utils/xlsxBuilder';

export interface MarkRow {
  courseTitle: string;
  studentName: string;
  studentEmail: string;
  quizTitle: string;
  marksObtained: number;
  totalMarks: number;
  percentage: number;
  submittedAt: string;
}

export interface CourseMarksExport {
  courseId: string;
  courseTitle: string;
  rows: MarkRow[];
}

const EXPORT_HEADERS = [
  'Course',
  'Student Name',
  'Student Email',
  'Exam Name',
  'Marks Obtained',
  'Total Marks',
  'Percentage (%)',
  'Submitted Date',
];

function exportError(message: string, statusCode: number): Error {
  return Object.assign(new Error(message), { statusCode });
}

export function slugifyCourseFilename(courseTitle: string): string {
  const slug = courseTitle
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 60);
  return slug || 'course';
}

export const exportService = {
  async getTeacherMarksData(
    teacherId: string,
    courseId: string,
    requesterRole: string = 'teacher'
  ): Promise<CourseMarksExport> {
    const trimmedCourseId = typeof courseId === 'string' ? courseId.trim() : '';
    if (!trimmedCourseId) {
      throw exportError('Select a single course to export marks. Multi-course combined exports are not allowed.', 400);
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
      .select('id, title, course_id')
      .eq('course_id', trimmedCourseId);
    if (requesterRole !== 'admin') {
      quizQuery = quizQuery.eq('teacher_id', teacherId);
    }

    const { data: quizzes, error: quizError } = await quizQuery;
    if (quizError) {
      throw exportError('Unable to load course exams for export. Please retry.', 503);
    }

    if (!quizzes || quizzes.length === 0) {
      return { courseId: course.id, courseTitle: course.title, rows: [] };
    }

    const quizIds = quizzes.map((q: any) => q.id);
    const quizMap = new Map(quizzes.map((q: any) => [q.id, q.title]));

    const { data: attempts, error: attemptsError } = await supabase
      .from('quiz_attempts')
      .select('*')
      .in('quiz_id', quizIds)
      .eq('status', 'completed')
      .order('completed_at', { ascending: false });

    if (attemptsError) {
      throw exportError('Unable to load student submissions for export. Please retry.', 503);
    }

    if (!attempts || attempts.length === 0) {
      return { courseId: course.id, courseTitle: course.title, rows: [] };
    }

    const userIds = [...new Set(attempts.map((a: any) => a.user_id))];
    const { data: users } = await supabase
      .from('users')
      .select('id, name, email')
      .in('id', userIds);

    const userMap = new Map(users?.map((u: any) => [u.id, u]) || []);

    const rows: MarkRow[] = attempts.map((attempt: any) => {
      const user = userMap.get(attempt.user_id) || { name: 'Unknown', email: '' };
      const maxScore = Number(attempt.max_score) || 0;
      const hasTeacherGrade = typeof attempt.teacher_grade === 'number' && Number.isFinite(attempt.teacher_grade);
      const rawScore = Number(attempt.score) || 0;
      const percentage = hasTeacherGrade
        ? Math.round(attempt.teacher_grade * 10) / 10
        : (maxScore > 0 ? Math.round((rawScore / maxScore) * 100 * 10) / 10 : 0);
      const marksObtained = hasTeacherGrade
        ? (maxScore > 0 ? Math.round((attempt.teacher_grade / 100) * maxScore * 10) / 10 : Math.round(attempt.teacher_grade * 10) / 10)
        : rawScore;

      return {
        courseTitle: course.title,
        studentName: user.name || 'Unknown',
        studentEmail: user.email || '',
        quizTitle: quizMap.get(attempt.quiz_id) || 'Unknown Exam',
        marksObtained,
        totalMarks: maxScore,
        percentage,
        submittedAt: attempt.completed_at
          ? new Date(attempt.completed_at).toISOString().split('T')[0]
          : 'N/A',
      };
    });

    return {
      courseId: course.id,
      courseTitle: course.title,
      rows,
    };
  },

  generateCSV(rows: MarkRow[]): string {
    const escapeCsvField = (field: string | number) => {
      const str = String(field);
      if (str.includes(',') || str.includes('"') || str.includes('\n') || str.includes('\r')) {
        return `"${str.replace(/"/g, '""')}"`;
      }
      return str;
    };

    const csvLines = [EXPORT_HEADERS.join(',')];

    for (const row of rows) {
      csvLines.push([
        escapeCsvField(row.courseTitle),
        escapeCsvField(row.studentName),
        escapeCsvField(row.studentEmail),
        escapeCsvField(row.quizTitle),
        row.marksObtained,
        row.totalMarks,
        row.percentage,
        row.submittedAt,
      ].join(','));
    }

    return csvLines.join('\n');
  },

  generateXLSX(rows: MarkRow[], courseTitle: string): Buffer {
    const dataRows = rows.map((row) => [
      row.courseTitle,
      row.studentName,
      row.studentEmail,
      row.quizTitle,
      row.marksObtained,
      row.totalMarks,
      row.percentage,
      row.submittedAt,
    ]);
    return buildXlsxWorkbook(courseTitle, EXPORT_HEADERS, dataRows);
  },
};
