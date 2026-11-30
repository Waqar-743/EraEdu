import { Request, Response } from 'express';
import { asyncHandler } from '../middleware/errorHandler';
import { exportService, slugifyCourseFilename } from '../services/exportService';

export const exportMarksCSV = asyncHandler(async (req: Request, res: Response) => {
  const teacherId = req.user!._id.toString();
  const role = req.user!.role;
  const courseId = typeof req.query.courseId === 'string' ? req.query.courseId.trim() : '';
  const rawFormat = typeof req.query.format === 'string' ? req.query.format.trim().toLowerCase() : 'xlsx';

  if (rawFormat !== 'xlsx' && rawFormat !== 'csv') {
    res.status(400).json({
      success: false,
      error: { message: 'Unsupported export format. Use "xlsx" or "csv".' },
    });
    return;
  }

  const { courseTitle, rows } = await exportService.getTeacherMarksData(teacherId, courseId, role);
  const dateStamp = new Date().toISOString().split('T')[0];
  const fileBase = `${slugifyCourseFilename(courseTitle)}_marks_${dateStamp}`;

  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Export-Row-Count', String(rows.length));
  res.setHeader('X-Export-Course-Title', encodeURIComponent(courseTitle));
  res.setHeader('Access-Control-Expose-Headers', 'Content-Disposition, X-Export-Row-Count, X-Export-Course-Title');

  if (rawFormat === 'csv') {
    const csv = `\uFEFF${exportService.generateCSV(rows)}`;
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${fileBase}.csv"`);
    res.status(200).send(csv);
    return;
  }

  const workbook = exportService.generateXLSX(rows, courseTitle);
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="${fileBase}.xlsx"`);
  res.status(200).send(workbook);
});
