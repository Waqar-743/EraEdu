import React, { useEffect } from 'react';
import { useParams, Link } from 'react-router-dom';
import { useQuiz } from '../../hooks/useQuiz';
import { CheckCircleIcon, ClockIcon } from '@heroicons/react/24/solid';
import { PencilSquareIcon } from '@heroicons/react/24/outline';
import { PostQuizFeedbackModal } from '../../components/shared';

const QuizResultsPage: React.FC = () => {
  const { attemptId } = useParams<{ attemptId: string }>();
  const { currentAttempt, loading, error, getAttemptResults } = useQuiz();

  useEffect(() => {
    if (attemptId) void getAttemptResults(attemptId);
  }, [attemptId, getAttemptResults]);

  if (loading) return <div className="flex min-h-screen items-center justify-center bg-primary-50"><span className="h-12 w-12 animate-spin rounded-full border-4 border-primary-200 border-t-primary-600" /></div>;

  if (error || !currentAttempt) {
    return <div className="flex min-h-screen items-center justify-center bg-primary-50 px-4"><div className="text-center"><p className="text-rose-700">{error || 'Results not found'}</p><Link to="/dashboard" className="mt-4 inline-block font-semibold text-primary-700 hover:text-primary-800">Return to Dashboard</Link></div></div>;
  }

  // Teacher-graded submissions deliberately return no marks or question review
  // until the teacher has manually assigned marks for the submission.
  const result: any = currentAttempt;
  const reviewPending = result.reviewPending === true;
  const answers = Array.isArray(result.answers) ? result.answers : [];
  const obtainedMarks = typeof result.obtainedMarks === 'number' && Number.isFinite(result.obtainedMarks)
    ? result.obtainedMarks
    : Number(result.score ?? 0);
  const maxScore = Number(result.maxScore ?? 0);
  const questions = Array.isArray(result.quiz?.questions) ? result.quiz.questions : [];
  const questionCount = Number(result.totalQuestions ?? questions.length ?? answers.length);

  const answerLabel = (answer: any) => {
    const match = typeof answer.questionId === 'string' ? answer.questionId.match(/-q(\d+)$/) : null;
    const question = match ? questions[Number(match[1])] : questions.find((item: any) => item._id === answer.questionId);
    if (typeof answer.selectedAnswer === 'number' && question?.options?.[answer.selectedAnswer] !== undefined) {
      return `${String.fromCharCode(65 + answer.selectedAnswer)}. ${question.options[answer.selectedAnswer]}`;
    }
    if (typeof answer.selectedAnswer === 'string' && answer.selectedAnswer.trim()) {
      return answer.selectedAnswer;
    }
    return answer.studentAnswer ?? 'No answer submitted';
  };

  return (
    <div className="min-h-screen bg-primary-50/60 px-4 py-12 sm:px-6 lg:px-8">
      {/* Teacher-exam feedback is keyed to teacher_quizzes; topic exams have a separate quiz table. */}
      {!result.isTopicExam && <PostQuizFeedbackModal attemptId={attemptId} />}
      <div className="mx-auto max-w-3xl overflow-hidden rounded-3xl border border-primary-900/10 bg-white shadow-soft">
        <div className="bg-[image:var(--gradient-brand-hero)] px-6 py-9 text-center text-white sm:px-10">
          <CheckCircleIcon className="mx-auto h-12 w-12 text-primary-200" />
          <h1 className="mt-3 font-display text-3xl">Exam submitted</h1>
          <p className="mt-2 text-sm text-white/70">Your answers have been saved securely.</p>
        </div>

        {reviewPending ? (
          <div className="px-6 py-10 text-center sm:px-10">
            <ClockIcon className="mx-auto h-14 w-14 text-amber-500" />
            <h2 className="mt-4 text-2xl font-bold text-ink-900">Awaiting teacher grading</h2>
            <p className="mx-auto mt-3 max-w-md text-sm leading-6 text-ink-500">Your submission was received successfully. No questions are auto-graded — your total marks and per-question marks will appear here once your teacher finishes grading.</p>
            <Link to="/dashboard" className="mt-7 inline-flex rounded-xl bg-primary-700 px-5 py-3 text-sm font-semibold text-white shadow-soft transition hover:bg-primary-800">Back to Dashboard</Link>
          </div>
        ) : (
          <div className="px-6 py-8 sm:px-10">
            {result.autoSubmitted && (
              <div className="mb-6 rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm font-medium text-amber-900">
                {result.submissionReason === 'time_expired'
                  ? 'This exam was automatically submitted when the time limit ended and graded by your teacher.'
                  : 'This exam was automatically submitted by the system and graded by your teacher.'}
              </div>
            )}
            <div className="text-center">
              <div className="mx-auto inline-flex min-h-[8rem] min-w-[8rem] flex-col items-center justify-center rounded-full bg-primary-50 px-6 ring-8 ring-primary-100">
                <span className="text-3xl font-bold text-primary-700">{obtainedMarks} / {maxScore}</span>
                <span className="text-xs font-semibold uppercase tracking-wide text-ink-500 mt-1">Marks</span>
              </div>
            </div>
            <dl className="mt-8 grid gap-4 sm:grid-cols-3">
              <div className="rounded-2xl bg-primary-50 p-5 text-center">
                <dt className="text-xs font-semibold uppercase tracking-wide text-ink-500">Total Marks</dt>
                <dd className="mt-2 text-2xl font-bold text-ink-900">{obtainedMarks} / {maxScore}</dd>
              </div>
              <div className="rounded-2xl bg-primary-50 p-5 text-center">
                <dt className="text-xs font-semibold uppercase tracking-wide text-ink-500">Questions</dt>
                <dd className="mt-2 text-2xl font-bold text-ink-900">{questionCount}</dd>
              </div>
              <div className="rounded-2xl bg-primary-50 p-5 text-center">
                <dt className="text-xs font-semibold uppercase tracking-wide text-ink-500">Status</dt>
                <dd className="mt-2 text-2xl font-bold capitalize text-ink-900">Graded</dd>
              </div>
            </dl>
            {result.teacherFeedback && (
              <div className="mt-6 rounded-xl border border-primary-200 bg-primary-50 p-4 text-sm text-primary-900">
                <p className="font-semibold">Teacher Feedback</p>
                <p className="mt-1 whitespace-pre-wrap">{result.teacherFeedback}</p>
              </div>
            )}
            {answers.length > 0 && (
              <>
                <h2 className="mt-9 text-lg font-bold text-ink-900">Question-by-Question Marks</h2>
                <ul className="mt-3 divide-y divide-ink-900/10">
                  {answers.map((answer: any, index: number) => {
                    const match = typeof answer.questionId === 'string' ? answer.questionId.match(/-q(\d+)$/) : null;
                    const question = match ? questions[Number(match[1])] : questions[index];
                    const pts = typeof question?.points === 'number' && question.points > 0 ? question.points : 1;
                    const hasAwarded = typeof answer.awardedPoints === 'number' && Number.isFinite(answer.awardedPoints);
                    return (
                      <li key={index} className="flex items-start justify-between gap-3 py-4">
                        <div className="flex gap-3">
                          {hasAwarded ? (
                            <CheckCircleIcon className="h-6 w-6 shrink-0 text-emerald-600" />
                          ) : (
                            <span className="h-6 w-6 shrink-0 rounded-full bg-primary-100 text-primary-700 flex items-center justify-center">
                              <PencilSquareIcon className="h-4 w-4" />
                            </span>
                          )}
                          <div>
                            <p className="text-sm font-semibold text-ink-900">
                              Question {index + 1}{question?.text ? `: ${question.text}` : ''}
                            </p>
                            <p className="mt-1 text-sm text-ink-600">
                              Your answer: <span className="font-medium text-ink-900">{answerLabel(answer)}</span>
                            </p>
                          </div>
                        </div>
                        <span className="shrink-0 rounded-full bg-green-100 px-2.5 py-0.5 text-xs font-semibold text-green-800">
                          {hasAwarded ? `${answer.awardedPoints} / ${pts} marks` : `Max ${pts} ${pts === 1 ? 'mark' : 'marks'}`}
                        </span>
                      </li>
                    );
                  })}
                </ul>
              </>
            )}
            <div className="mt-8 text-center">
              <Link to="/dashboard" className="inline-flex rounded-xl bg-primary-700 px-5 py-3 text-sm font-semibold text-white shadow-soft transition hover:bg-primary-800">Back to Dashboard</Link>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};

export default QuizResultsPage;
