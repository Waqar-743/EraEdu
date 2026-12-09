import { supabase } from '../config/supabase';
import crypto from 'crypto';

// Generate a unique 4-digit numeric code
function generateCode(): string {
  return crypto.randomInt(1000, 10000).toString();
}

export const quizCodeService = {
  // Generate a new quiz code
  async generateCode(quizId: string, courseId: string, teacherId: string, maxAttempts?: number, expiresAt?: Date) {
    // A code is an access-control credential, so its creator must own the
    // quiz and the supplied course must match the quiz's course.
    const { data: quiz, error: quizError } = await supabase
      .from('teacher_quizzes')
      .select('teacher_id, course_id')
      .eq('id', quizId)
      .single();
    if (quizError || !quiz) throw Object.assign(new Error('Exam not found'), { statusCode: 404 });
    if (quiz.teacher_id !== teacherId || quiz.course_id !== courseId) {
      throw Object.assign(new Error('Not authorized to manage access codes for this exam'), { statusCode: 403 });
    }
    if (courseId) {
      const { data: course, error: courseError } = await supabase
        .from('courses')
        .select('id, is_published')
        .eq('id', courseId)
        .maybeSingle();
      if (courseError) {
        throw Object.assign(new Error('Unable to verify course publication status. Please retry.'), { statusCode: 503 });
      }
      if (!course || course.is_published !== true) {
        throw Object.assign(new Error('Publish this course before generating exam codes.'), { statusCode: 403 });
      }
    }

    // Generate unique code
    let code = generateCode();
    let attempts = 0;
    const maxCodeAttempts = 10;

    // Ensure code is unique
    while (attempts < maxCodeAttempts) {
      const { data: existing } = await supabase
        .from('quiz_codes')
        .select('id')
        .eq('code', code)
        .single();

      if (!existing) break;
      code = generateCode();
      attempts++;
    }

    if (attempts >= maxCodeAttempts) {
      throw new Error('Failed to generate unique code. Please try again.');
    }

    const { data, error } = await supabase
      .from('quiz_codes')
      .insert([{
        quiz_id: quizId,
         course_id: courseId || null,
        created_by: teacherId,
        code,
        expires_at: expiresAt || null,
        is_active: true,
        access_count: 0,
        max_attempts: maxAttempts || null
      }])
      .select()
      .single();

    if (error) throw new Error(error.message);
    return data;
  },

  // Get quiz by code (for students) - now uses 4-digit code from teacher_quizzes
  async accessByCode(code: string, userId?: string, userRole?: string) {
    // First try to find quiz by access_code in teacher_quizzes
    const { data: quiz, error } = await supabase
      .from('teacher_quizzes')
      .select('*')
      .eq('access_code', code)
      .single();

    if (error || !quiz) {
      throw Object.assign(
        new Error('Incorrect exam code. Please check the 4-digit code from your teacher and try again.'),
        { statusCode: 404 }
      );
    }

    if (quiz.is_active === false) {
      throw Object.assign(
        new Error('This exam is currently inactive. Please contact your teacher.'),
        { statusCode: 403 }
      );
    }

    // If quiz is tied to a course, only enrolled students can access it
    if (quiz.course_id && userId && userRole === 'student') {
      const { data: enrollment, error: enrollmentError } = await supabase
        .from('enrollments')
        .select('id')
        .eq('user_id', userId)
        .eq('course_id', quiz.course_id)
        .maybeSingle();

      if (enrollmentError) {
        throw Object.assign(new Error('Unable to verify course access. Please retry.'), { statusCode: 503 });
      }
      if (!enrollment) {
        throw Object.assign(new Error('Join this exam\'s course from My Courses using the 6-character course code, then try the 4-digit exam code again.'), { statusCode: 403 });
      }
    }

    // Let the join screen clearly show a completed submission instead of
    // offering a second attempt. startQuizByCode enforces this again.
    let completedAttemptId: string | null = null;
    if (userId && userRole === 'student') {
      const { data: completedAttempt, error: attemptError } = await supabase
        .from('quiz_attempts')
        .select('id')
        .eq('user_id', userId)
        .eq('quiz_id', quiz.id)
        .eq('status', 'completed')
        .maybeSingle();
      if (attemptError) throw new Error(attemptError.message);
      completedAttemptId = completedAttempt?.id || null;
    }

    let courseTitle = 'General';
    if (quiz.course_id) {
      const { data: course, error: courseError } = await supabase
        .from('courses')
        .select('title, is_published')
        .eq('id', quiz.course_id)
        .maybeSingle();
      if (courseError) {
        throw Object.assign(new Error('Unable to verify course access. Please retry.'), { statusCode: 503 });
      }
      if (!course) {
        throw Object.assign(new Error('Ask your teacher to verify the course linked to this exam. Course access is unavailable.'), { statusCode: 403 });
      }
      if (course.is_published !== true && !completedAttemptId) {
        throw Object.assign(new Error('This exam\'s course is not published yet. Ask your teacher to publish the course before taking the exam.'), { statusCode: 403 });
      }
      courseTitle = course?.title || courseTitle;
    }

    // Calculate scheduled window & remaining time using server clock so late
    // joiners can enter anytime while the quiz window is open and finish within
    // the remaining time instead of being falsely blocked as expired.
    const serverNow = new Date();
    let expiresAt: string | null = null;
    let isExpired = false;
    let remainingSeconds: number | null = null;
    let inProgress = false;

    if (quiz.scheduled_start) {
      const scheduledTime = new Date(quiz.scheduled_start);
      const questionSeconds = Array.isArray(quiz.questions)
        ? quiz.questions.reduce((sum: number, q: any) => sum + (Number(q?.timeLimit) > 0 ? Number(q.timeLimit) : 60), 0)
        : 0;
      const durationMs = quiz.time_limit && Number(quiz.time_limit) > 0
        ? Number(quiz.time_limit) * 60 * 1000
        : Math.max(60, questionSeconds || 30 * 60) * 1000;
      const expiryDate = new Date(scheduledTime.getTime() + durationMs);
      expiresAt = expiryDate.toISOString();
      isExpired = serverNow.getTime() >= expiryDate.getTime();
      remainingSeconds = isExpired ? 0 : Math.max(0, Math.ceil((expiryDate.getTime() - serverNow.getTime()) / 1000));
      inProgress = serverNow.getTime() >= scheduledTime.getTime() && !isExpired;
    }

    const totalPoints = Array.isArray(quiz.questions)
      ? quiz.questions.reduce((sum: number, q: any) => {
          const pts = Number(q?.points);
          return sum + (Number.isInteger(pts) && pts >= 1 && pts <= 1000 ? pts : 1);
        }, 0)
      : 0;

    return {
      quiz: {
        _id: quiz.id,
        title: quiz.title,
        description: quiz.description,
        courseId: quiz.course_id || null,
        courseTitle,
        timeLimit: quiz.time_limit,
        questionCount: quiz.questions?.length || 0,
        totalPoints,
        scheduledStart: quiz.scheduled_start,
        cameraMonitoring: quiz.camera_monitoring !== false,
        serverNow: serverNow.toISOString(),
        expiresAt,
        remainingSeconds,
        inProgress,
        isExpired,
        alreadySubmitted: Boolean(completedAttemptId),
        completedAttemptId,
      },
      code: quiz.access_code
    };
  },

  // Get all codes for a quiz (teacher view)
  async getCodesForQuiz(quizId: string, teacherId: string) {
    const { data, error } = await supabase
      .from('quiz_codes')
      .select('*')
      .eq('quiz_id', quizId)
      .eq('created_by', teacherId)
      .order('created_at', { ascending: false });

    if (error) throw new Error(error.message);
    return data || [];
  },

  // Toggle code active status
  async toggleCode(code: string, teacherId: string, isActive: boolean) {
    const { data, error } = await supabase
      .from('quiz_codes')
      .update({ is_active: isActive })
      .eq('code', code.toUpperCase())
      .eq('created_by', teacherId)
      .select()
      .single();

    if (error) throw new Error(error.message);
    return data;
  },

  // Delete a code
  async deleteCode(code: string, teacherId: string) {
    const { error } = await supabase
      .from('quiz_codes')
      .delete()
      .eq('code', code.toUpperCase())
      .eq('created_by', teacherId);

    if (error) throw new Error(error.message);
    return { success: true };
  }
};
