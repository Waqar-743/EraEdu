import { useCallback, useMemo, useRef, useState } from 'react';
import { useLiveRefresh } from '../../../hooks/useLiveRefresh';
import api from '../../../services/api';
import { downloadQuizMarks, type MarksExportFormat } from '../../../services/marksExport';
import { hasTeacherGrade, submissionErrorMessage } from '../../../services/submissionView';
import toast from 'react-hot-toast';
import {
  MagnifyingGlassIcon,
  EyeIcon,
  CheckCircleIcon,
  ClockIcon,
  UserIcon,
  AcademicCapIcon,
  ExclamationTriangleIcon,
  PencilSquareIcon,
  ArrowDownTrayIcon,
} from '@heroicons/react/24/outline';

interface Violation {
  type?: string;
  violation_type?: string;
  timestamp: string;
  details?: unknown;
  severity?: string;
  detectionMethod?: string;
  detection_method?: string;
}

const eventLabel = (event: Violation) => {
  const type = String(event.type || event.violation_type || 'unknown').toLowerCase();
  return ({ tab_change: 'Tab change', tab_switch: 'Tab change', no_face: 'No face detected', face_away: 'Face away', focus_loss: 'Focus lost', fullscreen_exit: 'Fullscreen exited', window_resize: 'Window resized' } as Record<string, string>)[type]
    || type.replace(/[_-]+/g, ' ').replace(/\b\w/g, char => char.toUpperCase()) || 'Unrecognized monitoring event';
};
const detailSummary = (details: unknown) => {
  if (details == null || details === '') return 'No additional details recorded.';
  if (typeof details === 'string') {
    try { return detailSummary(JSON.parse(details)); } catch { return details; }
  }
  if (typeof details === 'object' && !Array.isArray(details)) {
    const value = details as Record<string, unknown>;
    for (const key of ['alertMessage', 'focus_state', 'key_name', 'detectionMethod']) {
      if (typeof value[key] === 'string' && value[key].trim()) return value[key];
    }
  }
  return 'Additional event context recorded.';
};
const rawDetails = (details: unknown) => typeof details === 'string' ? details : JSON.stringify(details ?? {}, null, 2);

const isShortAnswerQuestion = (question: any): boolean =>
  question?.questionType === 'shortAnswer' || !Array.isArray(question?.options) || question.options.length === 0;

const questionPointValue = (question: any): number =>
  typeof question?.points === 'number' && Number.isInteger(question.points) && question.points > 0
    ? question.points
    : 1;

const autoSubmittedReasonText = (reason?: string, violationLimit?: number): string => {
  if (reason === 'time_expired') {
    return 'This exam was automatically submitted by the system when the time limit expired.';
  }
  if (reason === 'excessive_violations') {
    const limitLabel = typeof violationLimit === 'number' && violationLimit > 0
      ? ` (${violationLimit} violation${violationLimit === 1 ? '' : 's'})`
      : '';
    return `This exam was automatically submitted by the system after reaching the exam's violation limit${limitLabel}.`;
  }
  return 'This exam was automatically submitted by the system.';
};

interface SubmissionAnswer {
  questionId: string;
  selectedAnswer: number | string | null;
  isCorrect: boolean | null;
  questionType?: 'multipleChoice' | 'shortAnswer';
  awardedPoints?: number | null;
  manuallyGraded?: boolean;
}

interface Submission {
  id: string;
  quizId: string;
  quizTitle: string;
  studentId: string;
  studentName: string;
  studentEmail: string;
  score: number;
  maxScore: number;
  percentage: number;
  hasShortAnswers?: boolean;
  mcqScore?: number;
  mcqMaxScore?: number;
  shortAnswerCount?: number;
  shortAnswerMaxScore?: number;
  shortAnswerScore?: number | null;
  status: string;
  startedAt: string;
  completedAt: string;
  teacherGrade?: number | null;
  teacherFeedback?: string;
  answers: SubmissionAnswer[];
  quizQuestions?: any[];
  violations?: Violation[];
  violationLimit?: number;
  autoSubmitted?: boolean;
  submissionReason?: string;
}

interface QuizDetails {
  id: string;
  title: string;
  violationLimit?: number;
  questions: any[];
}

const TeacherSubmissions = () => {
  const [submissions, setSubmissions] = useState<Submission[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [searchTerm, setSearchTerm] = useState('');
  const [selectedQuizId, setSelectedQuizId] = useState<string>('all');
  const [exportingFormat, setExportingFormat] = useState<MarksExportFormat | null>(null);
  const [selectedSubmission, setSelectedSubmission] = useState<Submission | null>(null);
  const [quizDetails, setQuizDetails] = useState<QuizDetails | null>(null);
  const [reviewError, setReviewError] = useState<string | null>(null);
  const [reviewLoading, setReviewLoading] = useState(false);
  const reviewRequest = useRef(0);
  const [gradeInput, setGradeInput] = useState('');
  const [feedbackInput, setFeedbackInput] = useState('');
  const [questionMarks, setQuestionMarks] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const [filter, setFilter] = useState<'all' | 'pending' | 'graded'>('all');

  const fetchSubmissions = useCallback(async () => {
    setLoadError(null);
    try {
      const response = await api.get('/quizzes/teacher/submissions');
      if (!Array.isArray(response.data?.data)) {
        throw new Error('Invalid submission response');
      }
      setSubmissions(response.data.data);
    } catch (error) {
      console.error('Error fetching submissions:', error);
      setSubmissions([]);
      setLoadError(submissionErrorMessage(error, 'Student submissions could not be loaded. Please retry.'));
    } finally {
      setLoading(false);
    }
  }, []);

  useLiveRefresh(fetchSubmissions, { enabled: !selectedSubmission });

  const quizOptions = useMemo(() => {
    const map = new Map<string, { id: string; title: string; count: number }>();
    for (const sub of submissions) {
      if (!sub.quizId) continue;
      const existing = map.get(sub.quizId);
      if (existing) {
        existing.count += 1;
      } else {
        map.set(sub.quizId, { id: sub.quizId, title: sub.quizTitle || 'Untitled Exam', count: 1 });
      }
    }
    return [...map.values()].sort((a, b) => a.title.localeCompare(b.title));
  }, [submissions]);

  const activeExportQuiz = useMemo(() => {
    if (selectedQuizId !== 'all') {
      return quizOptions.find((q) => q.id === selectedQuizId) || null;
    }
    if (quizOptions.length === 1) {
      return quizOptions[0];
    }
    return null;
  }, [quizOptions, selectedQuizId]);

  const handleExportSelectedQuiz = async (format: MarksExportFormat) => {
    if (!activeExportQuiz) {
      toast.error('Select a specific quiz from the Exam dropdown to download its marks.');
      return;
    }
    setExportingFormat(format);
    try {
      const result = await downloadQuizMarks(activeExportQuiz.id, activeExportQuiz.title, format);
      if (result.rowCount === 0) {
        toast(`No completed submissions found for "${activeExportQuiz.title}" yet.`);
        return;
      }
      toast.success(`Downloaded "${activeExportQuiz.title}" marks (${format.toUpperCase()})!`);
    } catch (error: any) {
      toast.error(error?.message || 'Failed to download quiz marks.');
    } finally {
      setExportingFormat(null);
    }
  };

  const reviewQuestions = useMemo(() => {
    if (selectedSubmission?.quizQuestions && selectedSubmission.quizQuestions.length > 0) {
      return selectedSubmission.quizQuestions;
    }
    return quizDetails?.questions || [];
  }, [selectedSubmission, quizDetails]);

  const reviewBreakdown = useMemo(() => {
    if (!selectedSubmission) {
      return {
        hasShortAnswers: false,
        mcqScore: 0,
        mcqMaxScore: 0,
        shortAnswerCount: 0,
        shortAnswerMaxScore: 0,
        enteredShortCount: 0,
        enteredShortTotal: 0,
        totalMaxScore: 0,
      };
    }

    let mcqScore = 0;
    let mcqMaxScore = 0;
    let shortAnswerCount = 0;
    let shortAnswerMaxScore = 0;
    let enteredShortCount = 0;
    let enteredShortTotal = 0;

    reviewQuestions.forEach((question: any, qIndex: number) => {
      const pts = questionPointValue(question);
      const qKey = `${selectedSubmission.quizId}-q${qIndex}`;
      const answer = selectedSubmission.answers.find((a) => a.questionId?.endsWith(`-q${qIndex}`));
      if (isShortAnswerQuestion(question)) {
        shortAnswerCount += 1;
        shortAnswerMaxScore += pts;
        const raw = questionMarks[qKey];
        if (raw !== undefined && raw.trim() !== '') {
          const parsed = Number(raw);
          if (Number.isFinite(parsed) && parsed >= 0) {
            enteredShortCount += 1;
            enteredShortTotal += Math.min(pts, parsed);
          }
        }
      } else {
        mcqMaxScore += pts;
        if (answer?.isCorrect === true) {
          mcqScore += pts;
        }
      }
    });

    const totalMaxScore = reviewQuestions.length > 0
      ? mcqMaxScore + shortAnswerMaxScore
      : (selectedSubmission.maxScore || 0);

    return {
      hasShortAnswers: shortAnswerCount > 0 || Boolean(selectedSubmission.hasShortAnswers),
      mcqScore,
      mcqMaxScore,
      shortAnswerCount,
      shortAnswerMaxScore,
      enteredShortCount,
      enteredShortTotal: Math.round(enteredShortTotal * 100) / 100,
      totalMaxScore,
    };
  }, [selectedSubmission, reviewQuestions, questionMarks]);

  const openReviewModal = async (submission: Submission) => {
    const requestId = ++reviewRequest.current;
    setSelectedSubmission(submission);
    setQuizDetails(null);
    setReviewError(null);
    setReviewLoading(true);

    const initialMarks: Record<string, string> = {};
    for (const ans of submission.answers || []) {
      if (ans.questionType === 'shortAnswer' && typeof ans.awardedPoints === 'number' && Number.isFinite(ans.awardedPoints)) {
        initialMarks[ans.questionId] = String(ans.awardedPoints);
      }
    }
    setQuestionMarks(initialMarks);

    if (hasTeacherGrade(submission.teacherGrade)) {
      setGradeInput(submission.teacherGrade.toString());
    } else if (submission.hasShortAnswers) {
      // Do not pre-fill a misleading auto-graded score when short questions await manual review.
      setGradeInput('');
    } else {
      setGradeInput(submission.percentage.toString());
    }
    setFeedbackInput(submission.teacherFeedback || '');

    // Fetch quiz details and violations
    try {
      const [quizResponse, violationsResponse] = await Promise.all([
        api.get(`/quizzes/teacher/quiz/${submission.quizId}`),
        api.get(`/quizzes/attempts/${submission.id}/violations`),
      ]);
      if (requestId !== reviewRequest.current) return;

      if (!Array.isArray(quizResponse.data?.data?.questions) || !Array.isArray(violationsResponse.data?.data)) {
        throw new Error('Invalid review response');
      }
      setQuizDetails(quizResponse.data.data);
      setSelectedSubmission(prev => prev ? {
        ...prev,
        violations: violationsResponse.data.data,
      } : null);
    } catch (error) {
      if (requestId !== reviewRequest.current) return;
      console.error('Error fetching details:', error);
      setReviewError(submissionErrorMessage(error, 'The exam or its monitoring records could not be loaded. Please retry.'));
    } finally {
      if (requestId === reviewRequest.current) setReviewLoading(false);
    }
  };

  const closeModal = () => {
    reviewRequest.current++;
    setSelectedSubmission(null);
    setQuizDetails(null);
    setReviewError(null);
    setReviewLoading(false);
    setGradeInput('');
    setFeedbackInput('');
    setQuestionMarks({});
  };

  const handleShortQuestionMarkChange = (qIndex: number, rawValue: string) => {
    if (!selectedSubmission) return;
    const qKey = `${selectedSubmission.quizId}-q${qIndex}`;
    const nextMarks = { ...questionMarks, [qKey]: rawValue };
    setQuestionMarks(nextMarks);

    let mcqEarned = 0;
    let shortEarned = 0;
    let totalMax = 0;
    let anyShortEntered = false;

    reviewQuestions.forEach((question: any, idx: number) => {
      const pts = questionPointValue(question);
      totalMax += pts;
      const key = `${selectedSubmission.quizId}-q${idx}`;
      if (isShortAnswerQuestion(question)) {
        const val = nextMarks[key];
        if (val !== undefined && val.trim() !== '') {
          const parsed = Number(val);
          if (Number.isFinite(parsed) && parsed >= 0) {
            anyShortEntered = true;
            shortEarned += Math.min(pts, parsed);
          }
        }
      } else {
        const ans = selectedSubmission.answers.find((a) => a.questionId?.endsWith(`-q${idx}`));
        if (ans?.isCorrect === true) mcqEarned += pts;
      }
    });

    if (anyShortEntered && totalMax > 0) {
      const pct = Math.min(100, Math.max(0, Math.round(((mcqEarned + shortEarned) / totalMax) * 100)));
      setGradeInput(String(pct));
    }
  };

  const handleSaveGrade = async () => {
    if (!selectedSubmission || reviewLoading || reviewError || reviewQuestions.length === 0) return;

    const questionGrades: Record<string, number> = {};
    for (let qIndex = 0; qIndex < reviewQuestions.length; qIndex += 1) {
      const question = reviewQuestions[qIndex];
      if (!isShortAnswerQuestion(question)) continue;
      const qKey = `${selectedSubmission.quizId}-q${qIndex}`;
      const raw = questionMarks[qKey];
      if (raw === undefined || raw.trim() === '') continue;
      const parsed = Number(raw);
      const maxPts = questionPointValue(question);
      if (!Number.isFinite(parsed) || parsed < 0 || parsed > maxPts) {
        toast.error(`Question ${qIndex + 1}: enter marks between 0 and ${maxPts}.`);
        return;
      }
      questionGrades[qKey] = Math.round(parsed * 100) / 100;
    }

    const grade = Number(gradeInput);
    if (!gradeInput.trim() || !Number.isFinite(grade) || grade < 0 || grade > 100) {
      toast.error('Enter a final grade from 0 to 100 (or score the short questions above).');
      return;
    }

    const roundedGrade = Math.round(grade);
    setSaving(true);
    try {
      await api.put(`/quizzes/submissions/${selectedSubmission.id}/grade`, {
        grade: roundedGrade,
        feedback: feedbackInput,
        ...(Object.keys(questionGrades).length > 0 ? { questionGrades } : {}),
      });

      toast.success('Grade saved and student notified!');

      // Update local state with saved teacher grade & per-question awarded points
      setSubmissions(current => current.map(s => {
        if (s.id !== selectedSubmission.id) return s;
        const updatedAnswers = (s.answers || []).map((ans) => {
          if (ans.questionId in questionGrades) {
            return {
              ...ans,
              isCorrect: null,
              awardedPoints: questionGrades[ans.questionId],
              manuallyGraded: true,
            };
          }
          return ans;
        });
        for (const [qId, awarded] of Object.entries(questionGrades)) {
          if (!updatedAnswers.some((ans) => ans.questionId === qId)) {
            updatedAnswers.push({
              questionId: qId,
              selectedAnswer: null,
              isCorrect: null,
              questionType: 'shortAnswer',
              awardedPoints: awarded,
              manuallyGraded: true,
            });
          }
        }
        const shortAwardedTotal = Object.keys(questionGrades).length > 0
          ? Math.round(Object.values(questionGrades).reduce((sum, v) => sum + v, 0) * 100) / 100
          : s.shortAnswerScore;
        const nextScore = s.hasShortAnswers && typeof shortAwardedTotal === 'number'
          ? Math.round(((s.mcqScore ?? 0) + shortAwardedTotal) * 100) / 100
          : s.score;

        return {
          ...s,
          teacherGrade: roundedGrade,
          teacherFeedback: feedbackInput,
          answers: updatedAnswers,
          shortAnswerScore: shortAwardedTotal,
          score: nextScore,
          percentage: roundedGrade,
        };
      }));

      closeModal();
    } catch (error) {
      toast.error(submissionErrorMessage(error, 'Failed to save grade. Please retry.'));
    } finally {
      setSaving(false);
    }
  };

  const filteredSubmissions = submissions.filter(sub => {
    const matchesQuiz = selectedQuizId === 'all' || sub.quizId === selectedQuizId;
    const matchesSearch =
      (sub.studentName || '').toLowerCase().includes(searchTerm.toLowerCase()) ||
      (sub.studentEmail || '').toLowerCase().includes(searchTerm.toLowerCase()) ||
      (sub.quizTitle || '').toLowerCase().includes(searchTerm.toLowerCase());

    if (!matchesQuiz || !matchesSearch) return false;
    if (filter === 'pending') return !hasTeacherGrade(sub.teacherGrade);
    if (filter === 'graded') return hasTeacherGrade(sub.teacherGrade);
    return true;
  });

  const pendingCount = submissions.filter(s => !hasTeacherGrade(s.teacherGrade)).length;
  const activeViolationLimit = quizDetails?.violationLimit ?? selectedSubmission?.violationLimit ?? 3;

  return (
    <div className="space-y-6">
      <header className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-gray-900">Student Submissions</h1>
          <p className="text-sm text-gray-500 mt-1">
            Review written responses, grade short questions manually, and download per-quiz Excel mark sheets
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {pendingCount > 0 && (
            <div className="inline-flex items-center gap-2 px-3.5 py-2 bg-orange-100 text-orange-700 rounded-lg text-sm">
              <ClockIcon className="h-4 w-4" />
              <span className="font-medium">{pendingCount} pending review</span>
            </div>
          )}
          <button
            type="button"
            onClick={() => void handleExportSelectedQuiz('xlsx')}
            disabled={exportingFormat !== null || quizOptions.length === 0}
            className="inline-flex items-center gap-2 px-4 py-2 bg-primary-700 text-white rounded-lg text-sm font-medium hover:bg-primary-800 disabled:opacity-50 transition-colors"
            title={activeExportQuiz ? `Download Excel mark sheet for ${activeExportQuiz.title}` : 'Select a quiz below to download its Excel mark sheet'}
          >
            <ArrowDownTrayIcon className="h-4 w-4" />
            {exportingFormat === 'xlsx'
              ? 'Downloading…'
              : activeExportQuiz
                ? `Excel: ${activeExportQuiz.title.slice(0, 22)}${activeExportQuiz.title.length > 22 ? '…' : ''}`
                : 'Download Quiz Excel'}
          </button>
          <button
            type="button"
            onClick={() => void handleExportSelectedQuiz('csv')}
            disabled={exportingFormat !== null || quizOptions.length === 0}
            className="inline-flex items-center gap-1.5 px-3 py-2 border border-gray-300 bg-white text-gray-700 rounded-lg text-sm font-medium hover:bg-gray-50 disabled:opacity-50 transition-colors"
            title={activeExportQuiz ? `Download CSV mark sheet for ${activeExportQuiz.title}` : 'Select a quiz below to download its CSV mark sheet'}
          >
            <ArrowDownTrayIcon className="h-4 w-4" />
            {exportingFormat === 'csv' ? 'Exporting…' : 'CSV'}
          </button>
        </div>
      </header>

      {/* Filters */}
      <div className="bg-white rounded-xl shadow-sm border border-gray-200 p-4">
        <div className="flex flex-col lg:flex-row gap-3">
          <div className="relative flex-1">
            <MagnifyingGlassIcon className="h-5 w-5 text-gray-400 absolute left-3 top-1/2 transform -translate-y-1/2" />
            <input
              type="text"
              placeholder="Search by student, email, or exam..."
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              className="w-full pl-10 pr-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-primary-500 focus:border-primary-500"
            />
          </div>
          <select
            aria-label="Filter by exam"
            value={selectedQuizId}
            onChange={(e) => setSelectedQuizId(e.target.value)}
            className="px-3 py-2 border border-gray-300 rounded-lg text-sm text-gray-700 bg-white focus:ring-2 focus:ring-primary-500 focus:border-primary-500 lg:w-64"
          >
            <option value="all">All Exams ({submissions.length})</option>
            {quizOptions.map((quiz) => (
              <option key={quiz.id} value={quiz.id}>
                {quiz.title} ({quiz.count})
              </option>
            ))}
          </select>
          <div className="flex gap-2">
            <button
              onClick={() => setFilter('all')}
              className={`px-4 py-2 rounded-lg font-medium transition-colors ${
                filter === 'all' ? 'bg-primary-700 text-white' : 'bg-gray-100 text-gray-600 hover:bg-gray-200'
              }`}
            >
              All
            </button>
            <button
              onClick={() => setFilter('pending')}
              className={`px-4 py-2 rounded-lg font-medium transition-colors ${
                filter === 'pending' ? 'bg-orange-600 text-white' : 'bg-gray-100 text-gray-600 hover:bg-gray-200'
              }`}
            >
              Pending
            </button>
            <button
              onClick={() => setFilter('graded')}
              className={`px-4 py-2 rounded-lg font-medium transition-colors ${
                filter === 'graded' ? 'bg-green-600 text-white' : 'bg-gray-100 text-gray-600 hover:bg-gray-200'
              }`}
            >
              Graded
            </button>
          </div>
        </div>
      </div>

      {/* Submissions List */}
      <div className="bg-white rounded-xl shadow-sm border border-gray-200">
        {loading ? (
          <div className="p-8 text-center">
            <div className="animate-spin rounded-full h-8 w-8 border-t-2 border-b-2 border-primary-600 mx-auto"></div>
          </div>
        ) : loadError ? (
          <div role="alert" className="p-8 text-center text-red-800">
            <p>{loadError}</p>
            <button
              type="button"
              onClick={fetchSubmissions}
              className="mt-3 font-semibold text-primary-700 underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2"
            >
              Retry
            </button>
          </div>
        ) : filteredSubmissions.length === 0 ? (
          <div className="p-8 text-center text-gray-500">
            <AcademicCapIcon className="h-12 w-12 mx-auto text-gray-300 mb-4" />
            <p>No submissions found</p>
          </div>
        ) : (
          <div className="divide-y divide-gray-200">
            {filteredSubmissions.map((submission) => {
              const hasShort = Boolean(submission.hasShortAnswers);
              const mcqMax = submission.mcqMaxScore ?? 0;
              const mcqEarned = submission.mcqScore ?? submission.score;
              return (
                <div key={submission.id} className="p-4 hover:bg-gray-50 transition-colors">
                  <div className="flex flex-wrap items-center justify-between gap-4">
                    <div className="flex items-center gap-4">
                      <div className="h-10 w-10 bg-primary-100 rounded-full flex items-center justify-center">
                        <UserIcon className="h-5 w-5 text-primary-700" />
                      </div>
                      <div>
                        <p className="font-medium text-gray-900">{submission.studentName}</p>
                        <p className="text-sm text-gray-500">{submission.studentEmail}</p>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-6">
                      <div className="text-center">
                        <p className="text-sm text-gray-500">Exam</p>
                        <p className="font-medium text-gray-900">{submission.quizTitle}</p>
                      </div>

                      <div className="text-center">
                        {hasShort ? (
                          <>
                            <p className="text-sm text-gray-500">
                              {mcqMax > 0 ? 'MCQ Auto' : 'Short Questions'}
                            </p>
                            {mcqMax > 0 ? (
                              <p className="font-medium text-gray-900">
                                {mcqEarned}/{mcqMax}{' '}
                                <span className="text-xs font-normal text-amber-700">
                                  + {typeof submission.shortAnswerScore === 'number'
                                    ? `${submission.shortAnswerScore}/${submission.shortAnswerMaxScore ?? 0} manual`
                                    : `${submission.shortAnswerMaxScore ?? 0} pts manual`}
                                </span>
                              </p>
                            ) : (
                              <p className="font-medium text-amber-700">
                                {typeof submission.shortAnswerScore === 'number'
                                  ? `${submission.shortAnswerScore}/${submission.maxScore} pts`
                                  : `Manual (${submission.maxScore} pts)`}
                              </p>
                            )}
                          </>
                        ) : (
                          <>
                            <p className="text-sm text-gray-500">Auto Score</p>
                            <p className="font-medium text-gray-900">{submission.score}/{submission.maxScore}</p>
                          </>
                        )}
                      </div>

                      <div className="text-center">
                        <p className="text-sm text-gray-500">Grade</p>
                        {hasTeacherGrade(submission.teacherGrade) ? (
                          <p className="font-medium text-green-600">{submission.teacherGrade}%</p>
                        ) : (
                          <p className="font-medium text-orange-600">Pending</p>
                        )}
                      </div>

                      <div className="text-center">
                        <p className="text-sm text-gray-500">Submitted</p>
                        <p className="font-medium text-gray-900">
                          {new Date(submission.completedAt).toLocaleDateString()}
                        </p>
                      </div>

                      {submission.violations && submission.violations.length > 0 && (
                        <div className="text-center">
                          <p className="text-sm text-gray-500">Violations</p>
                          <p className="font-medium text-red-600 flex items-center gap-1">
                            <ExclamationTriangleIcon className="h-4 w-4" />
                            {submission.violations.length}
                          </p>
                        </div>
                      )}

                      <button
                        onClick={() => openReviewModal(submission)}
                        className="inline-flex items-center gap-2 px-4 py-2 bg-primary-700 text-white rounded-lg hover:bg-primary-800 transition-colors"
                      >
                        <EyeIcon className="h-4 w-4" />
                        Review
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Review Modal */}
      {selectedSubmission && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50 overflow-y-auto p-4">
          <div className="bg-white rounded-xl max-w-4xl w-full max-h-[90vh] overflow-y-auto">
            <div className="sticky top-0 bg-white border-b px-6 py-4 flex items-center justify-between z-20">
              <div>
                <h3 className="text-lg font-semibold text-gray-900">Review Submission</h3>
                <p className="text-sm text-gray-500">
                  {selectedSubmission.studentName} - {selectedSubmission.quizTitle}
                </p>
              </div>
              <button onClick={closeModal} className="text-gray-400 hover:text-gray-600">
                <span className="text-2xl">&times;</span>
              </button>
            </div>

            <div className="p-6">
              {/* Score Summary */}
              {reviewBreakdown.hasShortAnswers ? (
                <div className="mb-6 space-y-3">
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                    <div className="bg-primary-50 rounded-lg p-4 text-center">
                      <p className="text-2xl font-bold text-primary-700">
                        {reviewBreakdown.mcqMaxScore > 0
                          ? `${reviewBreakdown.mcqScore}/${reviewBreakdown.mcqMaxScore}`
                          : 'Manual Only'}
                      </p>
                      <p className="text-sm text-gray-600">
                        {reviewBreakdown.mcqMaxScore > 0 ? 'MCQ Auto Points' : 'No MCQ Questions'}
                      </p>
                    </div>
                    <div className="bg-amber-50 rounded-lg p-4 text-center">
                      <p className="text-2xl font-bold text-amber-700">
                        {reviewBreakdown.enteredShortCount > 0
                          ? `${reviewBreakdown.enteredShortTotal}/${reviewBreakdown.shortAnswerMaxScore}`
                          : `Pending / ${reviewBreakdown.shortAnswerMaxScore}`}
                      </p>
                      <p className="text-sm text-gray-600">Short Question Marks</p>
                    </div>
                    <div className="bg-green-50 rounded-lg p-4 text-center">
                      <p className="text-2xl font-bold text-green-700">
                        {gradeInput.trim() !== '' && Number.isFinite(Number(gradeInput))
                          ? `${Math.round(Number(gradeInput))}%`
                          : 'Pending'}
                      </p>
                      <p className="text-sm text-gray-600">
                        Final Grade ({Math.round((reviewBreakdown.mcqScore + reviewBreakdown.enteredShortTotal) * 100) / 100}/{reviewBreakdown.totalMaxScore} pts)
                      </p>
                    </div>
                  </div>
                  <p className="text-xs text-gray-500">
                    MCQs are auto-graded automatically. Short questions are never auto-graded — enter marks for each short question below to calculate the final grade.
                  </p>
                </div>
              ) : (
                <div className="grid grid-cols-3 gap-4 mb-6">
                  <div className="bg-primary-50 rounded-lg p-4 text-center">
                    <p className="text-3xl font-bold text-primary-700">{selectedSubmission.percentage}%</p>
                    <p className="text-sm text-gray-500">Auto Score</p>
                  </div>
                  <div className="bg-green-50 rounded-lg p-4 text-center">
                    <p className="text-3xl font-bold text-green-600">
                      {selectedSubmission.score}/{selectedSubmission.maxScore}
                    </p>
                    <p className="text-sm text-gray-500">Auto Points</p>
                  </div>
                  <div className="bg-primary-50 rounded-lg p-4 text-center">
                    <p className="text-sm font-medium text-primary-700">
                      {new Date(selectedSubmission.completedAt).toLocaleString()}
                    </p>
                    <p className="text-sm text-gray-500">Submitted At</p>
                  </div>
                </div>
              )}

              {/* Questions Review */}
              {reviewQuestions.length > 0 && (
                <div className="mb-6">
                  <h4 className="font-medium text-gray-900 mb-4">Questions & Answers</h4>
                  <div className="space-y-4">
                    {reviewQuestions.map((question: any, qIndex: number) => {
                      const qKey = `${selectedSubmission.quizId}-q${qIndex}`;
                      const answer = selectedSubmission.answers.find((a) =>
                        a.questionId?.endsWith(`-q${qIndex}`),
                      );
                      const selectedIndex = typeof answer?.selectedAnswer === 'number' ? answer.selectedAnswer : -1;
                      const isShortAnswer = isShortAnswerQuestion(question);
                      const isCorrect = !isShortAnswer && answer?.isCorrect === true;
                      const pts = questionPointValue(question);
                      const rawManualMark = questionMarks[qKey] ?? '';
                      const parsedManualMark = rawManualMark.trim() !== '' ? Number(rawManualMark) : null;
                      const hasValidManualMark = parsedManualMark !== null && Number.isFinite(parsedManualMark) && parsedManualMark >= 0 && parsedManualMark <= pts;

                      return (
                        <div key={qIndex} className="border rounded-lg p-4">
                          <div className="flex items-start gap-3 mb-3">
                            {isShortAnswer ? (
                              hasValidManualMark && parsedManualMark > 0 ? (
                                <CheckCircleIcon className="h-6 w-6 text-green-500 flex-shrink-0" title="Teacher graded" />
                              ) : (
                                <span
                                  className={`h-6 w-6 rounded-full flex-shrink-0 flex items-center justify-center ${
                                    hasValidManualMark ? 'bg-gray-100 text-gray-600' : 'bg-amber-100 text-amber-700'
                                  }`}
                                  title={hasValidManualMark ? 'Teacher graded' : 'Pending manual grading'}
                                >
                                  <PencilSquareIcon className="h-4 w-4" />
                                </span>
                              )
                            ) : isCorrect ? (
                              <CheckCircleIcon className="h-6 w-6 text-green-500 flex-shrink-0" />
                            ) : (
                              <span className="h-6 w-6 rounded-full bg-red-100 flex-shrink-0 flex items-center justify-center text-red-600 text-sm font-bold">✗</span>
                            )}
                            <div className="flex-1">
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <p className="font-medium text-gray-900">Q{qIndex + 1}: {question.text}</p>
                                <div className="flex items-center gap-1.5">
                                  <span className="inline-flex items-center rounded-full bg-gray-100 px-2 py-0.5 text-xs font-medium text-gray-700">
                                    {isShortAnswer ? 'Short Question' : 'MCQ'}
                                  </span>
                                  {isShortAnswer ? (
                                    <span className={`inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium ${
                                      hasValidManualMark
                                        ? 'bg-green-100 text-green-800'
                                        : 'bg-amber-100 text-amber-800'
                                    }`}>
                                      {hasValidManualMark ? `Awarded: ${parsedManualMark}/${pts} ${pts === 1 ? 'pt' : 'pts'}` : 'Manual Grading'}
                                    </span>
                                  ) : (
                                    <span className="inline-flex items-center rounded-full bg-primary-50 px-2 py-0.5 text-xs font-semibold text-primary-700">
                                      {isCorrect ? pts : 0}/{pts} {pts === 1 ? 'pt' : 'pts'}
                                    </span>
                                  )}
                                  {isShortAnswer && (
                                    <span className="inline-flex items-center rounded-full bg-primary-50 px-2 py-0.5 text-xs font-semibold text-primary-700">
                                      {pts} {pts === 1 ? 'pt' : 'pts'}
                                    </span>
                                  )}
                                </div>
                              </div>
                              {isShortAnswer ? (
                                <div className="mt-2 space-y-3">
                                  <div className="rounded bg-gray-50 p-3 text-sm text-gray-800 whitespace-pre-wrap">
                                    <span className="font-medium text-gray-900">Student response:</span>{' '}
                                    {typeof answer?.selectedAnswer === 'string' && answer.selectedAnswer.trim()
                                      ? answer.selectedAnswer
                                      : <span className="italic text-gray-400">No response submitted</span>}
                                  </div>
                                  {typeof question.answerText === 'string' && question.answerText.trim() && (
                                    <div className="rounded bg-blue-50 border border-blue-100 p-2.5 text-xs text-blue-800">
                                      <span className="font-semibold">Reference answer (teacher only):</span> {question.answerText}
                                    </div>
                                  )}
                                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-200 bg-amber-50/50 px-3 py-2">
                                    <label htmlFor={`short-mark-${qIndex}`} className="text-xs font-semibold text-gray-700">
                                      Marks Awarded (0 – {pts}):
                                    </label>
                                    <div className="flex flex-wrap items-center gap-2">
                                      <input
                                        id={`short-mark-${qIndex}`}
                                        type="number"
                                        min="0"
                                        max={pts}
                                        step="0.5"
                                        value={rawManualMark}
                                        onChange={(e) => handleShortQuestionMarkChange(qIndex, e.target.value)}
                                        placeholder={`0–${pts}`}
                                        className="w-24 rounded-md border border-gray-300 bg-white px-2.5 py-1 text-sm font-medium text-gray-900 focus:border-primary-500 focus:ring-2 focus:ring-primary-500"
                                      />
                                      <span className="text-xs text-gray-500">/ {pts} {pts === 1 ? 'pt' : 'pts'}</span>
                                      <div className="flex items-center gap-1">
                                        <button
                                          type="button"
                                          onClick={() => handleShortQuestionMarkChange(qIndex, '0')}
                                          className="rounded border border-gray-300 bg-white px-2 py-0.5 text-xs font-medium text-gray-700 hover:bg-gray-100"
                                        >
                                          0
                                        </button>
                                        {pts >= 2 && (
                                          <button
                                            type="button"
                                            onClick={() => handleShortQuestionMarkChange(qIndex, String(Math.round((pts / 2) * 10) / 10))}
                                            className="rounded border border-gray-300 bg-white px-2 py-0.5 text-xs font-medium text-gray-700 hover:bg-gray-100"
                                          >
                                            {Math.round((pts / 2) * 10) / 10}
                                          </button>
                                        )}
                                        <button
                                          type="button"
                                          onClick={() => handleShortQuestionMarkChange(qIndex, String(pts))}
                                          className="rounded border border-primary-300 bg-primary-50 px-2 py-0.5 text-xs font-medium text-primary-700 hover:bg-primary-100"
                                        >
                                          Full ({pts})
                                        </button>
                                      </div>
                                    </div>
                                  </div>
                                </div>
                              ) : (
                                <div className="mt-2 space-y-1">
                                  {question.options.map((opt: string, oIndex: number) => (
                                    <div
                                      key={oIndex}
                                      className={`p-2 rounded text-sm ${
                                        oIndex === question.correctAnswer
                                          ? 'bg-green-100 text-green-800'
                                          : oIndex === selectedIndex
                                          ? 'bg-red-100 text-red-800'
                                          : 'bg-gray-50 text-gray-600'
                                      }`}
                                    >
                                      {String.fromCharCode(65 + oIndex)}. {opt}
                                      {oIndex === question.correctAnswer && ' ✓'}
                                      {oIndex === selectedIndex && oIndex !== question.correctAnswer && ' (Student)'}
                                    </div>
                                  ))}
                                </div>
                              )}
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Violations Section */}
              <div className="mb-6 border-t pt-6">
                <div className="flex items-center justify-between mb-4">
                  <h4 className="font-medium text-gray-900">Security & Rule Violations</h4>
                  <div className={`px-3 py-1 rounded-full text-sm font-bold ${
                    reviewError || reviewLoading ? 'bg-amber-100 text-amber-900' :
                    (selectedSubmission.violations?.length || 0) >= activeViolationLimit ? 'bg-red-100 text-red-700' :
                    (selectedSubmission.violations?.length || 0) > 0 ? 'bg-orange-100 text-orange-700' :
                    'bg-green-100 text-green-700'
                  }`}>
                    {reviewLoading ? 'Loading monitoring records…' : reviewError ? 'Monitoring unavailable' : `${selectedSubmission.violations?.length || 0} Total Violations`}
                  </div>
                </div>

                {reviewLoading ? <p role="status" className="text-sm text-gray-600">Loading review details…</p> : reviewError ? (
                  <div role="alert" className="mb-4 rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-800">
                    <p>{reviewError}</p>
                    <button
                      type="button"
                      onClick={() => void openReviewModal(selectedSubmission)}
                      className="mt-2 font-semibold underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2"
                    >
                      Retry loading review details
                    </button>
                  </div>
                ) : (
                  <>
                    {selectedSubmission.autoSubmitted && (
                      <div className="mb-4 bg-red-100 border border-red-400 text-red-700 px-4 py-3 rounded relative" role="alert">
                        <div className="flex items-center gap-2">
                          <ExclamationTriangleIcon className="h-5 w-5" />
                          <strong className="font-bold">Auto-Submitted! </strong>
                        </div>
                        <span className="block sm:inline ml-7">
                          {autoSubmittedReasonText(selectedSubmission.submissionReason, activeViolationLimit)}
                        </span>
                      </div>
                    )}

                    {selectedSubmission.violations && selectedSubmission.violations.length > 0 ? (
                      <div className="bg-gray-50 rounded-lg p-4 border border-gray-200">
                        <p className="text-sm font-medium text-gray-500 mb-3">Violation Timeline</p>
                        <div className="space-y-3 max-h-60 overflow-y-auto pr-2">
                          {selectedSubmission.violations.map((v, i) => (
                            <div key={i} className="flex gap-4 relative">
                              {i !== (selectedSubmission.violations?.length || 0) - 1 && (
                                <div className="absolute left-[11px] top-6 bottom-[-12px] w-[2px] bg-gray-200"></div>
                              )}

                              <div className={`h-6 w-6 rounded-full flex-shrink-0 z-10 flex items-center justify-center ${
                                (v.type || v.violation_type || '').includes('tab') ? 'bg-orange-500' :
                                (v.type || v.violation_type || '').includes('copy') ? 'bg-red-500' :
                                'bg-primary-500'
                              }`}>
                                <ExclamationTriangleIcon className="h-4 w-4 text-white" />
                              </div>

                              <div className="flex-1 pb-4">
                                <div className="flex items-center justify-between">
                                  <p className="text-sm font-bold text-gray-900">{eventLabel(v)}</p>
                                  <span className="text-xs text-gray-500">
                                    {new Date(v.timestamp).toLocaleTimeString()}
                                  </span>
                                </div>
                                <p className="text-xs text-gray-600 mt-1">{detailSummary(v.details)}</p>
                                <p className="text-xs text-gray-500 mt-1">Severity: {v.severity || 'low'} · Detection: {v.detectionMethod || v.detection_method || 'unknown'}</p>
                                {Boolean(v.details) && <details className="mt-1 text-xs text-gray-500"><summary className="cursor-pointer">Technical event data</summary><pre className="mt-1 whitespace-pre-wrap break-words">{rawDetails(v.details)}</pre></details>}
                              </div>
                            </div>
                          ))}
                        </div>
                      </div>
                    ) : (
                      <div className="bg-green-50 text-green-700 p-4 rounded-lg text-sm flex items-center gap-2">
                        <CheckCircleIcon className="h-5 w-5" />
                        No violations detected during this attempt.
                      </div>
                    )}
                  </>
                )}
              </div>

              {/* Grading Section */}
              <div className="border-t pt-6">
                <h4 className="font-medium text-gray-900 mb-4">Grade & Feedback Corner</h4>
                <div className="grid grid-cols-2 gap-4">
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-1">
                      Final Grade (%)
                    </label>
                    <input
                      type="number"
                      min="0"
                      max="100"
                      value={gradeInput}
                      onChange={(e) => setGradeInput(e.target.value)}
                      className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-primary-500 focus:border-primary-500"
                      placeholder={reviewBreakdown.hasShortAnswers ? 'Auto-calculated from marks above or enter 0–100' : 'Enter grade'}
                    />
                  </div>
                  <div className="col-span-2">
                    <label className="block text-sm font-medium text-gray-700 mb-1">
                      Feedback for Student
                    </label>
                    <textarea
                      value={feedbackInput}
                      onChange={(e) => setFeedbackInput(e.target.value)}
                      rows={3}
                      className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-primary-500 focus:border-primary-500"
                      placeholder="Write feedback for the student..."
                    />
                  </div>
                </div>
              </div>
            </div>

            <div className="sticky bottom-0 bg-gray-50 border-t px-6 py-4 flex justify-end gap-3 z-20">
              <button
                onClick={closeModal}
                className="px-4 py-2 text-gray-600 hover:text-gray-800"
              >
                Cancel
              </button>
              <button
                onClick={handleSaveGrade}
                disabled={saving || reviewLoading || !!reviewError || reviewQuestions.length === 0}
                className="px-6 py-2 bg-primary-700 text-white rounded-lg hover:bg-primary-800 disabled:opacity-50 flex items-center gap-2"
              >
                {saving ? (
                  <>
                    <span className="animate-spin h-4 w-4 border-2 border-white border-t-transparent rounded-full"></span>
                    Saving...
                  </>
                ) : (
                  <>
                    <CheckCircleIcon className="h-5 w-5" />
                    Save Grade
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default TeacherSubmissions;
