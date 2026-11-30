import React, { useCallback } from 'react';
import { useParams, Link } from 'react-router-dom';
import { useCourses } from '../../hooks/useCourses';
import { useLiveRefresh } from '../../hooks/useLiveRefresh';
import { BookOpenIcon, CheckCircleIcon } from '@heroicons/react/24/outline';
import { useAuthStore } from '../../store/authStore';

const CourseDetailPage: React.FC = () => {
  const { courseId: id } = useParams<{ courseId: string }>();
  const role = useAuthStore(state => state.user?.role);
  const { 
    currentCourse, 
    topics, 
    loading, 
    error, 
    enrolling,
    fetchCourseById, 
    enrollInCourse 
  } = useCourses();

  const refreshCourse = useCallback(async () => {
    if (id) await fetchCourseById(id, true);
  }, [id, fetchCourseById]);
  useLiveRefresh(refreshCourse, { enabled: !!id });

  if ((loading && !currentCourse) || (id && !currentCourse && !error)) {
    return (
      <div className="flex justify-center items-center h-64">
        <div className="animate-spin rounded-full h-12 w-12 border-t-2 border-b-2 border-primary-500"></div>
      </div>
    );
  }

  if (!currentCourse) {
    return (
      <div className="bg-red-50 border-l-4 border-red-400 p-4">
        <div className="flex">
          <div className="ml-3">
            <p className="text-sm text-red-700">{error || (id ? 'Course not found' : 'A course ID is required.')}</p>
            {id && <button type="button" onClick={() => void fetchCourseById(id)} className="mt-2 block text-sm font-medium text-red-700 underline">Retry</button>}
            <Link to={`/dashboard/${role || 'student'}/courses`} className="text-sm font-medium text-red-700 hover:text-red-600 mt-2 inline-block">
              &larr; Back to Courses
            </Link>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {error && (
        <div role="alert" className="rounded-md border border-red-200 bg-red-50 p-4 text-sm text-red-700">
          {error} <button className="ml-2 font-medium underline" onClick={() => id && fetchCourseById(id, true)}>Retry</button>
        </div>
      )}
      {/* Course Header */}
      <div className="bg-white border border-ink-200 shadow-sm overflow-hidden rounded-2xl">
        <div className="px-6 py-5">
          <div className="flex flex-wrap justify-between items-start gap-4">
            <div>
              <h1 className="font-display text-2xl sm:text-3xl font-bold text-ink-900">{currentCourse.title}</h1>
              <p className="mt-1 max-w-2xl text-sm text-ink-500">{currentCourse.category} • {currentCourse.difficulty}</p>
            </div>
            {role === 'student' && (currentCourse.isEnrolled ? (
              <span className="inline-flex items-center rounded-lg bg-green-50 border border-green-200 px-4 py-2 text-sm font-medium text-green-800">Enrolled</span>
            ) : (
              <button
                onClick={() => id && enrollInCourse(id)}
                disabled={enrolling}
                className="inline-flex items-center px-4 py-2 border border-transparent text-sm font-semibold rounded-lg shadow-sm text-white bg-primary-700 hover:bg-primary-800 disabled:cursor-wait disabled:opacity-60 focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-primary-500 transition-colors"
              >
                {enrolling ? 'Enrolling...' : 'Enroll Now'}
              </button>
            ))}
          </div>
        </div>
        <div className="border-t border-ink-200 px-6 py-5">
          <dl className="grid grid-cols-1 gap-x-4 gap-y-8 sm:grid-cols-2">
            <div className="sm:col-span-2">
              <dt className="text-xs font-medium uppercase tracking-wider text-ink-500">Description</dt>
              <dd className="mt-1.5 text-sm leading-relaxed text-ink-700">{currentCourse.description}</dd>
            </div>
          </dl>
        </div>
      </div>

      {/* Topics List */}
      <div className="bg-white border border-ink-200 shadow-sm overflow-hidden rounded-2xl">
        <div className="px-6 py-5">
          <h3 className="font-display text-lg font-semibold text-ink-900">Course Topics</h3>
          <p className="mt-1 max-w-2xl text-sm text-ink-500">Master these topics to complete the course.</p>
        </div>
        <div className="border-t border-ink-200">
          {!topics.length && <p className="px-6 py-5 text-sm text-ink-500">{currentCourse.canViewTopics ? 'Your teacher has not added topics yet. New topics appear here automatically.' : 'Topics are available after you enroll in this course.'}</p>}
          <ul role="list" className="divide-y divide-ink-200">
            {topics.map((topic, index) => (
              <li key={topic._id}>
                <div className="px-6 py-4 hover:bg-ink-50 transition-colors">
                  <div className="flex flex-wrap items-center justify-between gap-4">
                    <div className="flex items-center">
                      <div className="flex-shrink-0 h-10 w-10 rounded-xl bg-primary-100 flex items-center justify-center text-primary-700 font-bold">
                        {index + 1}
                      </div>
                      <div className="ml-4">
                        <h4 className="text-base font-semibold text-ink-900">{topic.title}</h4>
                        <p className="text-sm text-ink-500">{topic.description}</p>
                      </div>
                    </div>
                    <div className="flex items-center gap-3">
                      <Link
                        to={`/courses/${id}/topics/${topic._id}`}
                        className="inline-flex items-center px-3.5 py-2 border border-ink-300 shadow-sm text-xs font-semibold rounded-lg text-ink-700 bg-white hover:bg-ink-50 focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-primary-500 transition-colors"
                      >
                        <BookOpenIcon className="-ml-0.5 mr-1.5 h-4 w-4 text-ink-500" aria-hidden="true" />
                        Study
                      </Link>
                      <Link
                        to={`/quiz/start/${topic._id}`}
                        className="inline-flex items-center px-3.5 py-2 border border-transparent shadow-sm text-xs font-semibold rounded-lg text-white bg-primary-700 hover:bg-primary-800 focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-primary-500 transition-colors"
                      >
                        <CheckCircleIcon className="-ml-0.5 mr-1.5 h-4 w-4" aria-hidden="true" />
                        Take Exam
                      </Link>
                    </div>
                  </div>
                </div>
              </li>
            ))}
          </ul>
        </div>
      </div>
    </div>
  );
};

export default CourseDetailPage;
