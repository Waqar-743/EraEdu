import api from './api';

export type MarksExportFormat = 'xlsx' | 'csv';

function slugifyCourseTitle(title: string): string {
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 60);
  return slug || 'course';
}

export async function downloadCourseMarks(
  courseId: string,
  courseTitle: string,
  format: MarksExportFormat = 'xlsx'
): Promise<{ rowCount: number; filename: string }> {
  if (!courseId) {
    throw new Error('Please select a course before exporting marks.');
  }

  try {
    const response = await api.get('/analytics/teacher/export-marks', {
      params: { courseId, format },
      responseType: 'blob',
    });

    const rowCountHeader = response.headers?.['x-export-row-count'];
    const rowCount = rowCountHeader !== undefined ? Number(rowCountHeader) : -1;

    if (rowCount === 0) {
      return { rowCount: 0, filename: '' };
    }

    const mimeType = format === 'xlsx'
      ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
      : 'text/csv;charset=utf-8';
    const dateStamp = new Date().toISOString().split('T')[0];
    const filename = `${slugifyCourseTitle(courseTitle)}_marks_${dateStamp}.${format}`;

    const blob = response.data instanceof Blob
      ? response.data
      : new Blob([response.data], { type: mimeType });

    const url = window.URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.setAttribute('download', filename);
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => window.URL.revokeObjectURL(url), 1000);

    return { rowCount, filename };
  } catch (error: any) {
    let message = 'Failed to export course marks. Please try again.';
    const errorBlob = error.response?.data;

    if (errorBlob instanceof Blob) {
      try {
        const payload = JSON.parse(await errorBlob.text());
        message = payload?.error?.message || payload?.message || message;
      } catch {
        // Keep safe default message
      }
    } else {
      message = error.response?.data?.error?.message || error.response?.data?.message || error.message || message;
    }

    throw new Error(message);
  }
}
