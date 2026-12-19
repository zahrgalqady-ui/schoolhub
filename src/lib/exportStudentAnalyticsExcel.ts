import type { StudentAnalyticsResponseDto } from '../../shared/schemas.ts';
import { UNASSIGNED_STAGE_KEY } from '../../shared/studentAnalytics.ts';

export interface ExportStudentAnalyticsOptions {
  data: StudentAnalyticsResponseDto;
  isAr: boolean;
  selectedStage: string;
  selectedGroupName: string | null;
  selectedTerm: string;
}

function sanitizeFilePart(raw: string): string {
  return raw
    .trim()
    .replace(/[\\/:*?"<>|]+/g, '-')
    .replace(/\s+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 40);
}

function formatStageDisplay(stage: string, isAr: boolean): string {
  if (stage === UNASSIGNED_STAGE_KEY) {
    return isAr ? 'غير مصنف' : 'Unassigned';
  }
  return stage;
}

function estimateCellWidth(val: unknown): number {
  if (val === null || val === undefined) return 0;
  const text = String(val);
  // Arabic characters often render slightly wider in Excel proportional fonts
  const hasArabic = /[\u0600-\u06FF]/.test(text);
  return Math.ceil(text.length * (hasArabic ? 1.3 : 1.1));
}

export async function exportStudentAnalyticsExcel(
  options: ExportStudentAnalyticsOptions,
): Promise<string> {
  const { data, isAr, selectedStage, selectedGroupName, selectedTerm } = options;

  const excelJsModule = await import('exceljs');
  const ExcelJS =
    (excelJsModule as unknown as { default?: typeof import('exceljs') }).default ?? excelJsModule;

  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'SchoolHub';
  workbook.created = new Date();

  const stageLabel =
    selectedStage === 'all'
      ? isAr
        ? 'الكل'
        : 'All'
      : formatStageDisplay(selectedStage, isAr);
  const groupLabel = selectedGroupName ?? (isAr ? 'الكل' : 'All');
  const termLabel = selectedTerm === 'all' ? (isAr ? 'الكل' : 'All') : selectedTerm;
  const todayStr = new Date().toISOString().slice(0, 10);

  const filterSummary = isAr
    ? `المرحلة: ${stageLabel}  |  المجموعة: ${groupLabel}  |  الفصل: ${termLabel}  |  معيار النجاح: ≥ ${data.passThreshold}/${data.maxScore}  |  التاريخ: ${todayStr}`
    : `Stage: ${stageLabel}  |  Group: ${groupLabel}  |  Term: ${termLabel}  |  Pass >= ${data.passThreshold}/${data.maxScore}  |  Date: ${todayStr}`;

  const applyColumnWidths = (
    sheet: import('exceljs').Worksheet,
    headers: string[],
    rowsData: Array<Array<string | number>>,
    minWidths: number[],
  ) => {
    headers.forEach((header, colIdx) => {
      let maxLen = Math.max(minWidths[colIdx] ?? 12, estimateCellWidth(header));
      for (const row of rowsData) {
        const len = estimateCellWidth(row[colIdx]);
        if (len > maxLen) maxLen = len;
      }
      sheet.getColumn(colIdx + 1).width = Math.min(Math.max(maxLen + 5, 12), 42);
    });
  };

  const styleBanner = (
    sheet: import('exceljs').Worksheet,
    title: string,
    colCount: number,
  ) => {
    const lastColLetter = sheet.getColumn(colCount).letter;
    sheet.mergeCells(`A1:${lastColLetter}1`);
    const titleCell = sheet.getCell('A1');
    titleCell.value = title;
    titleCell.font = { bold: true, size: 13, color: { argb: 'FFFFFFFF' } };
    titleCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1E3A8A' } };
    titleCell.alignment = {
      horizontal: isAr ? 'right' : 'left',
      vertical: 'middle',
      readingOrder: isAr ? 'rtl' : 'ltr',
    };
    sheet.getRow(1).height = 28;

    sheet.mergeCells(`A2:${lastColLetter}2`);
    const metaCell = sheet.getCell('A2');
    metaCell.value = filterSummary;
    metaCell.font = { size: 10, color: { argb: 'FF334155' } };
    metaCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF1F5F9' } };
    metaCell.alignment = {
      horizontal: isAr ? 'right' : 'left',
      vertical: 'middle',
      readingOrder: isAr ? 'rtl' : 'ltr',
    };
    sheet.getRow(2).height = 22;
    sheet.getRow(3).height = 10;
  };

  const styleHeaderRow = (row: import('exceljs').Row) => {
    row.height = 25;
    row.eachCell((cell) => {
      cell.font = { bold: true, size: 11, color: { argb: 'FFFFFFFF' } };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF2563EB' } };
      cell.alignment = {
        horizontal: 'center',
        vertical: 'middle',
        wrapText: true,
        readingOrder: isAr ? 'rtl' : 'ltr',
      };
      cell.border = {
        top: { style: 'thin', color: { argb: 'FF1D4ED8' } },
        bottom: { style: 'medium', color: { argb: 'FF1E40AF' } },
        left: { style: 'thin', color: { argb: 'FF1D4ED8' } },
        right: { style: 'thin', color: { argb: 'FF1D4ED8' } },
      };
    });
  };

  const thinBorder = {
    top: { style: 'thin' as const, color: { argb: 'FFE2E8F0' } },
    bottom: { style: 'thin' as const, color: { argb: 'FFE2E8F0' } },
    left: { style: 'thin' as const, color: { argb: 'FFE2E8F0' } },
    right: { style: 'thin' as const, color: { argb: 'FFE2E8F0' } },
  };

  // Sheet 1: Stages & Groups Summary
  const summarySheet = workbook.addWorksheet(
    isAr ? 'ملخص المراحل والمجموعات' : 'Stages & Groups Summary',
    {
      views: [{ state: 'frozen', ySplit: 4, rightToLeft: isAr }],
    },
  );

  const summaryHeaders = isAr
    ? [
        'المرحلة الدراسية',
        'المجموعة / الشعبة',
        'الطلاب المسجلون',
        'الطلاب المقيّمون',
        'عدد الناجحين',
        'متوسط الدرجات (/100)',
        'نسبة النجاح (%)',
      ]
    : [
        'Stage / Grade Level',
        'Group / Section',
        'Enrolled Students',
        'Graded Students',
        'Passed Students',
        'Average Score (/100)',
        'Pass Rate (%)',
      ];

  styleBanner(
    summarySheet,
    isAr ? 'تقرير تحليل نتائج الطلاب — ملخص المراحل والمجموعات' : 'Student Results Analytics — Stages & Groups Summary',
    summaryHeaders.length,
  );

  const summaryHeaderRow = summarySheet.getRow(4);
  summaryHeaderRow.values = summaryHeaders;
  styleHeaderRow(summaryHeaderRow);

  const summaryRowsRaw: Array<Array<string | number>> = data.groupSummaries.map((bucket) => [
    formatStageDisplay(bucket.gradeLevel, isAr),
    bucket.groupName ? formatStageDisplay(bucket.groupName, isAr) : '—',
    bucket.enrolledStudentsCount,
    bucket.gradedStudentsCount,
    bucket.passedStudentsCount,
    bucket.gradedStudentsCount > 0 ? bucket.averageScore : 0,
    bucket.gradedStudentsCount > 0 ? bucket.passRate / 100 : 0,
  ]);

  summaryRowsRaw.forEach((vals, idx) => {
    const row = summarySheet.getRow(5 + idx);
    row.values = vals;
    row.height = 21;
    const isEven = idx % 2 === 1;
    row.eachCell((cell, colNumber) => {
      cell.border = thinBorder;
      if (isEven) {
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF8FAFC' } };
      }
      cell.alignment = {
        horizontal: colNumber <= 2 ? (isAr ? 'right' : 'left') : 'center',
        vertical: 'middle',
        readingOrder: isAr ? 'rtl' : 'ltr',
      };
      if (colNumber >= 3 && colNumber <= 5) {
        cell.numFmt = '#,##0';
      } else if (colNumber === 6) {
        cell.numFmt = '0.0';
      } else if (colNumber === 7) {
        cell.numFmt = '0.0%';
      }
    });
  });

  // Total / Overall row
  const totalRowIdx = 5 + summaryRowsRaw.length;
  const totalRow = summarySheet.getRow(totalRowIdx);
  totalRow.values = [
    isAr ? 'الإجمالي العام' : 'Overall Total',
    groupLabel,
    data.kpis.enrolledStudentsCount,
    data.kpis.gradedStudentsCount,
    data.kpis.passedStudentsCount,
    data.kpis.averageScore,
    data.kpis.gradedStudentsCount > 0 ? data.kpis.passRate / 100 : 0,
  ];
  totalRow.height = 24;
  totalRow.eachCell((cell, colNumber) => {
    cell.font = { bold: true, size: 11, color: { argb: 'FF0F172A' } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFDBEAFE' } };
    cell.border = {
      top: { style: 'medium', color: { argb: 'FF2563EB' } },
      bottom: { style: 'medium', color: { argb: 'FF2563EB' } },
      left: { style: 'thin', color: { argb: 'FF93C5FD' } },
      right: { style: 'thin', color: { argb: 'FF93C5FD' } },
    };
    cell.alignment = {
      horizontal: colNumber <= 2 ? (isAr ? 'right' : 'left') : 'center',
      vertical: 'middle',
      readingOrder: isAr ? 'rtl' : 'ltr',
    };
    if (colNumber >= 3 && colNumber <= 5) cell.numFmt = '#,##0';
    else if (colNumber === 6) cell.numFmt = '0.0';
    else if (colNumber === 7) cell.numFmt = '0.0%';
  });

  applyColumnWidths(
    summarySheet,
    summaryHeaders,
    [...summaryRowsRaw, totalRow.values.slice(1) as Array<string | number>],
    [20, 22, 16, 16, 14, 18, 16],
  );

  // Sheet 2: Filtered Student Details
  const detailsSheet = workbook.addWorksheet(
    isAr ? 'تفاصيل الطلاب' : 'Student Details',
    {
      views: [{ state: 'frozen', ySplit: 4, rightToLeft: isAr }],
    },
  );

  const detailHeaders = isAr
    ? [
        'الرقم المدرسي',
        'اسم الطالب',
        'المرحلة الدراسية',
        'المجموعة / الشعبة',
        'عدد المواد',
        'المعدل (/100)',
        'أعلى درجة',
        'أدنى درجة',
        'النتيجة',
      ]
    : [
        'Student Code',
        'Student Name',
        'Stage / Grade Level',
        'Group / Section',
        'Subjects',
        'Average (/100)',
        'Highest',
        'Lowest',
        'Result',
      ];

  styleBanner(
    detailsSheet,
    isAr ? 'تقرير تحليل نتائج الطلاب — التفاصيل الفردية' : 'Student Results Analytics — Student Details',
    detailHeaders.length,
  );

  const detailHeaderRow = detailsSheet.getRow(4);
  detailHeaderRow.values = detailHeaders;
  styleHeaderRow(detailHeaderRow);

  const detailRowsRaw: Array<Array<string | number>> = data.studentDetails.map((stu) => [
    stu.studentCode,
    stu.studentName,
    formatStageDisplay(stu.gradeLevel, isAr),
    formatStageDisplay(stu.groupName, isAr),
    stu.recordsCount,
    stu.averageScore,
    stu.highestScore,
    stu.lowestScore,
    stu.passed ? (isAr ? 'ناجح' : 'Passed') : isAr ? 'دون حد النجاح' : 'Below Pass',
  ]);

  detailRowsRaw.forEach((vals, idx) => {
    const stu = data.studentDetails[idx];
    const row = detailsSheet.getRow(5 + idx);
    row.values = vals;
    row.height = 21;
    const isEven = idx % 2 === 1;
    row.eachCell((cell, colNumber) => {
      cell.border = thinBorder;
      if (isEven) {
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF8FAFC' } };
      }
      cell.alignment = {
        horizontal: colNumber === 2 || colNumber === 3 || colNumber === 4 ? (isAr ? 'right' : 'left') : 'center',
        vertical: 'middle',
        readingOrder: isAr ? 'rtl' : 'ltr',
      };
      if (colNumber === 5 || colNumber === 7 || colNumber === 8) {
        cell.numFmt = '#,##0';
      } else if (colNumber === 6) {
        cell.numFmt = '0.0';
      } else if (colNumber === 9) {
        cell.font = {
          bold: true,
          size: 10,
          color: { argb: stu.passed ? 'FF166534' : 'FF991B1B' },
        };
        cell.fill = {
          type: 'pattern',
          pattern: 'solid',
          fgColor: { argb: stu.passed ? 'FFDCFCE7' : 'FFFEE2E2' },
        };
      }
    });
  });

  applyColumnWidths(
    detailsSheet,
    detailHeaders,
    detailRowsRaw,
    [14, 24, 18, 22, 12, 15, 13, 13, 16],
  );

  const filterTag =
    selectedGroupName
      ? sanitizeFilePart(selectedGroupName)
      : selectedStage !== 'all'
        ? sanitizeFilePart(formatStageDisplay(selectedStage, isAr))
        : isAr
          ? 'الكل'
          : 'All';

  const filename = isAr
    ? `تحليل_الطلاب_${filterTag || 'الكل'}_${todayStr}.xlsx`
    : `student_analytics_${filterTag || 'All'}_${todayStr}.xlsx`;

  const buffer = await workbook.xlsx.writeBuffer();
  const blob = new Blob([buffer], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 1000);

  return filename;
}
