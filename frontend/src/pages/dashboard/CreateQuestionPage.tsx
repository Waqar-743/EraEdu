import { useState } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { PlusIcon, CheckIcon, ArrowLeftIcon } from '@heroicons/react/24/outline';
import api from '../../services/api';
import toast from 'react-hot-toast';
import { getErrorMessage } from '../../utils/errorMessage';

type QuestionType = 'multipleChoice' | 'shortAnswer';
type Difficulty = 'Easy' | 'Medium' | 'Hard';

const CreateQuestionPage = () => {
  const { topicId } = useParams();
  const navigate = useNavigate();
  
  const [questionType, setQuestionType] = useState<QuestionType>('multipleChoice');
  const [questionText, setQuestionText] = useState('');
  const [difficulty, setDifficulty] = useState<Difficulty>('Medium');
  const [points, setPoints] = useState<number>(1);
  const [loading, setLoading] = useState(false);

  // MCQ specific
  const [options, setOptions] = useState(['', '', '', '']);
  const [correctAnswerIndex, setCorrectAnswerIndex] = useState<number>(0);

  const handleOptionChange = (index: number, value: string) => {
    const newOptions = [...options];
    newOptions[index] = value;
    setOptions(newOptions);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();

    if (!questionText.trim()) {
      toast.error('Please enter a question');
      return;
    }

    if (!Number.isInteger(points) || points < 1 || points > 1000) {
      toast.error('Points must be a whole number between 1 and 1000');
      return;
    }

    if (questionType === 'multipleChoice') {
      const filledOptions = options.filter(o => o.trim());
      if (filledOptions.length < 4) {
        toast.error('Please fill all 4 options');
        return;
      }
    }

    setLoading(true);

    try {
      const payload: any = {
        topicId,
        questionText,
        questionType,
        difficulty,
        points,
      };

      if (questionType === 'multipleChoice') {
        payload.options = options;
        payload.correctAnswer = correctAnswerIndex;
      } else {
        payload.correctAnswers = [];
      }

      await api.post('/questions', payload);
      toast.success('Question created successfully!');
      
      // Reset form
      setQuestionText('');
      setPoints(1);
      setOptions(['', '', '', '']);
      setCorrectAnswerIndex(0);
    } catch (error: any) {
      toast.error(getErrorMessage(error, 'Failed to create question.'));
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="max-w-3xl mx-auto px-4 py-8">
      <button
        onClick={() => navigate(-1)}
        className="inline-flex items-center gap-2 text-sm font-medium text-ink-600 hover:text-ink-900 mb-6 transition-colors"
      >
        <ArrowLeftIcon className="h-4 w-4" />
        Back
      </button>

      <h1 className="font-display text-2xl font-bold text-ink-900 mb-6">Create New Question</h1>

      <form onSubmit={handleSubmit} className="space-y-6">
        {/* Question Type Selection */}
        <div className="bg-white border border-ink-200 shadow-sm rounded-xl p-6">
          <h2 className="text-base font-semibold text-ink-900 mb-4">Step 1: Question Type</h2>
          <div className="flex flex-wrap gap-6">
            <label className="flex items-center cursor-pointer">
              <input
                type="radio"
                name="questionType"
                value="multipleChoice"
                checked={questionType === 'multipleChoice'}
                onChange={() => setQuestionType('multipleChoice')}
                className="h-4 w-4 text-primary-600 focus:ring-primary-500"
              />
              <span className="ml-2 text-sm text-ink-700">Multiple Choice (MCQ)</span>
            </label>
            <label className="flex items-center cursor-pointer">
              <input
                type="radio"
                name="questionType"
                value="shortAnswer"
                checked={questionType === 'shortAnswer'}
                onChange={() => setQuestionType('shortAnswer')}
                className="h-4 w-4 text-primary-600 focus:ring-primary-500"
              />
              <span className="ml-2 text-sm text-ink-700">Short Question</span>
            </label>
          </div>
        </div>

        {/* Question Details */}
        <div className="bg-white border border-ink-200 shadow-sm rounded-xl p-6">
          <h2 className="text-base font-semibold text-ink-900 mb-4">Step 2: Question</h2>
          
          {/* Question Text */}
          <div className="mb-4">
            <label className="block text-sm font-medium text-ink-700 mb-1">
              Question Text
            </label>
            <textarea
              value={questionText}
              onChange={(e) => setQuestionText(e.target.value)}
              rows={3}
              className="w-full px-3 py-2 border border-ink-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-primary-500 focus:border-primary-500"
              placeholder="Enter your question here..."
            />
          </div>

          {/* Difficulty & Points */}
          <div className={`grid grid-cols-1 sm:grid-cols-2 gap-4 ${questionType === 'multipleChoice' ? 'mb-4' : ''}`}>
            <div>
              <label className="block text-sm font-medium text-ink-700 mb-1">
                Difficulty Level
              </label>
              <div className="flex space-x-4 pt-1">
                {(['Easy', 'Medium', 'Hard'] as Difficulty[]).map((level) => (
                  <label key={level} className="flex items-center cursor-pointer">
                    <input
                      type="radio"
                      name="difficulty"
                      value={level}
                      checked={difficulty === level}
                      onChange={() => setDifficulty(level)}
                      className="h-4 w-4 text-primary-600 focus:ring-primary-500"
                    />
                    <span className="ml-2 text-sm text-ink-700">{level}</span>
                  </label>
                ))}
              </div>
            </div>
            <div>
              <label htmlFor="question-points" className="block text-sm font-medium text-ink-700 mb-1">
                Points
              </label>
              <input
                id="question-points"
                type="number"
                min={1}
                max={1000}
                step={1}
                value={points}
                onChange={(e) => {
                  const parsed = parseInt(e.target.value, 10);
                  setPoints(Number.isNaN(parsed) ? 1 : Math.min(1000, Math.max(1, parsed)));
                }}
                className="w-32 px-3 py-2 border border-ink-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-primary-500 focus:border-primary-500"
                required
              />
            </div>
          </div>

          {/* MCQ Options */}
          {questionType === 'multipleChoice' && (
            <div>
              <label className="block text-sm font-medium text-ink-700 mb-2">
                Answer Options
              </label>
              <div className="space-y-3">
                {options.map((option, index) => (
                  <div key={index} className="flex items-center space-x-3">
                    <input
                      type="radio"
                      name="correctAnswer"
                      checked={correctAnswerIndex === index}
                      onChange={() => setCorrectAnswerIndex(index)}
                      className="h-4 w-4 text-green-600 focus:ring-green-500"
                      title="Mark as correct answer"
                    />
                    <input
                      type="text"
                      value={option}
                      onChange={(e) => handleOptionChange(index, e.target.value)}
                      className="flex-1 px-3 py-2 border border-ink-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-primary-500 focus:border-primary-500"
                      placeholder={`Option ${String.fromCharCode(65 + index)}`}
                    />
                    {correctAnswerIndex === index && (
                      <span className="text-green-600 text-sm flex items-center gap-1 font-medium">
                        <CheckIcon className="h-4 w-4" /> Correct
                      </span>
                    )}
                  </div>
                ))}
              </div>
              <p className="text-xs text-ink-500 mt-2">
                Select the radio button next to the correct answer
              </p>
            </div>
          )}
        </div>

        {/* Actions */}
        <div className="flex justify-end gap-3">
          <button
            type="button"
            onClick={() => navigate(-1)}
            className="px-4 py-2 border border-ink-300 rounded-lg text-sm font-medium text-ink-700 bg-white hover:bg-ink-50 transition-colors"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={loading}
            className="px-4 py-2 bg-primary-700 text-white text-sm font-semibold rounded-lg hover:bg-primary-800 disabled:opacity-50 inline-flex items-center gap-2 transition-colors"
          >
            {loading ? (
              <span className="animate-spin h-4 w-4 border-2 border-white border-t-transparent rounded-full" />
            ) : (
              <PlusIcon className="h-4 w-4" />
            )}
            Save Question
          </button>
        </div>
      </form>
    </div>
  );
};

export default CreateQuestionPage;
