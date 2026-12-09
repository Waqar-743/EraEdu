import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { KeyIcon, ArrowRightIcon, ExclamationCircleIcon } from '@heroicons/react/24/outline';
import api from '../../services/api';
import { getErrorMessage } from '../../utils/errorMessage';
import toast from 'react-hot-toast';

const AccessByCodePage = () => {
  const navigate = useNavigate();
  const [code, setCode] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [quizDetails, setQuizDetails] = useState<any>(null);

  const handleCodeChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const value = e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8);
    setCode(value);
    setError(null);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    
    if (code.length < 4) {
      const msg = 'Please enter a valid exam code.';
      setError(msg);
      toast.error(msg);
      return;
    }

    setLoading(true);
    setError(null);

    try {
      const response = await api.get(`/quizzes/access-by-code/${code}`);
      setQuizDetails(response.data.data);
      toast.success('Exam found!');
    } catch (err: any) {
      const message = getErrorMessage(err, 'Incorrect or expired exam code. Please check and try again.');
      setError(message);
      toast.error(message);
    } finally {
      setLoading(false);
    }
  };

  const handleStartQuiz = () => {
    if (quizDetails?.quiz?.topic_id) {
      navigate(`/quiz/topic/${quizDetails.quiz.topic_id}?code=${code}`);
    }
  };

  const handleTryAnother = () => {
    setCode('');
    setQuizDetails(null);
    setError(null);
  };

  return (
    <div className="min-h-screen bg-ink-50 flex flex-col justify-center py-12 sm:px-6 lg:px-8">
      <div className="sm:mx-auto sm:w-full sm:max-w-md">
        <div className="flex justify-center">
          <div className="h-14 w-14 bg-primary-100 rounded-2xl flex items-center justify-center ring-1 ring-primary-200">
            <KeyIcon className="h-7 w-7 text-primary-700" />
          </div>
        </div>
        <h2 className="mt-5 text-center font-display text-3xl font-bold text-ink-900">
          Access Exam via Code
        </h2>
        <p className="mt-2 text-center text-sm text-ink-600">
          Enter the 8-character code provided by your teacher
        </p>
      </div>

      <div className="mt-8 sm:mx-auto sm:w-full sm:max-w-md">
        <div className="bg-white py-8 px-6 rounded-2xl border border-ink-200 shadow-soft sm:px-10">
          {!quizDetails ? (
            <form onSubmit={handleSubmit} className="space-y-6">
              <div>
                <label htmlFor="code" className="block text-sm font-medium text-ink-700">
                  Exam Code
                </label>
                <div className="mt-1.5">
                  <input
                    id="code"
                    name="code"
                    type="text"
                    value={code}
                    onChange={handleCodeChange}
                    placeholder="ABCD1234"
                    className="appearance-none block w-full px-3 py-3 border border-ink-300 rounded-xl shadow-sm placeholder-ink-400 focus:outline-none focus:ring-2 focus:ring-primary-500 focus:border-primary-500 text-center text-2xl tracking-widest font-mono uppercase"
                    maxLength={8}
                  />
                </div>
                <p className="mt-2 text-xs text-ink-500 text-center">
                  {code.length}/8 characters
                </p>
              </div>

              {error && (
                <div className="rounded-xl border border-red-200 bg-red-50 p-4">
                  <div className="flex items-start gap-2.5">
                    <ExclamationCircleIcon className="h-5 w-5 text-red-500 flex-shrink-0" />
                    <p className="text-sm text-red-700">{error}</p>
                  </div>
                </div>
              )}

              <button
                type="submit"
                disabled={loading}
                className="w-full flex justify-center items-center py-3 px-4 border border-transparent rounded-xl shadow-sm text-sm font-semibold text-white bg-primary-700 hover:bg-primary-800 focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-primary-500 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
              >
                {loading ? (
                  <span className="animate-spin h-5 w-5 border-2 border-white border-t-transparent rounded-full" />
                ) : (
                  <>
                    Access Exam
                    <ArrowRightIcon className="ml-2 h-4 w-4" />
                  </>
                )}
              </button>
            </form>
          ) : (
            <div className="space-y-6">
              <div className="bg-green-50 border border-green-200 rounded-xl p-4">
                <h3 className="text-lg font-semibold text-green-800">Exam Found!</h3>
                <div className="mt-3 space-y-2">
                  <p className="text-sm text-ink-600">
                    <span className="font-medium text-ink-800">Exam:</span> {quizDetails.quiz?.title || 'Untitled Exam'}
                  </p>
                  {quizDetails.course && (
                    <p className="text-sm text-ink-600">
                      <span className="font-medium text-ink-800">Course:</span> {quizDetails.course.title}
                    </p>
                  )}
                  {quizDetails.quiz?.time_limit && (
                    <p className="text-sm text-ink-600">
                      <span className="font-medium text-ink-800">Time Limit:</span> {quizDetails.quiz.time_limit} minutes
                    </p>
                  )}
                  {quizDetails.quiz?.description && (
                    <p className="text-sm text-ink-600 mt-2">
                      {quizDetails.quiz.description}
                    </p>
                  )}
                </div>
              </div>

              <div className="bg-amber-50 border border-amber-200 rounded-xl p-4">
                <p className="text-sm text-amber-800">
                  <strong>Important:</strong> Once you start the exam, do not switch tabs or windows.
                  Any suspicious activity will be recorded.
                </p>
              </div>

              <div className="flex gap-3">
                <button
                  onClick={handleTryAnother}
                  className="flex-1 py-2.5 px-4 border border-ink-300 rounded-xl shadow-sm text-sm font-medium text-ink-700 bg-white hover:bg-ink-50 focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-primary-500 transition-colors"
                >
                  Try Another Code
                </button>
                <button
                  onClick={handleStartQuiz}
                  className="flex-1 py-2.5 px-4 border border-transparent rounded-xl shadow-sm text-sm font-semibold text-white bg-primary-700 hover:bg-primary-800 focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-primary-500 transition-colors"
                >
                  Start Exam
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

export default AccessByCodePage;
