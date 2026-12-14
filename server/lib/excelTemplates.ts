import * as XLSX from 'xlsx';

export interface ExcelTemplateDefinition {
  filename: string;
  sheetName: string;
  instructionsSheetName: string;
  instructions: string[];
  headers: string[];
  sampleRow: Record<string, unknown>;
  dropdowns?: Record<string, string[]>;
}

export const STUDENTS_TEMPLATE_DEF: ExcelTemplateDefinition = {
  filename: 'SchoolHub_Students_Template.xlsx',
  sheetName: 'Students_Data',
  instructionsSheetName: 'Instructions_تعليمات',
  instructions: [
    'تعليمات استخدام قالب استيراد الطلاب في SchoolHub:',
    '1. لا تقم بتغيير أسماء الأعمدة في ورقة البيانات (Students_Data).',
    '2. حقول الإدخال الإلزامية هي: Student_Name, Exam_Number, Student_Number, Gender.',
    '3. عمود Gender يجب أن يكون إما Male أو Female (أو ذكر / أنثى).',
    '4. سيتم ربط الطلاب بالصف والشعبة والمجموعة التي تختارها من واجهة التطبيق عند رفع الملف.',
    '5. الأرقام والمعرفات (مثل الرقم الامتحاني والطلابي) تُحفظ كنصوص للحفاظ على الأصفار في البداية.',
  ],
  headers: ['Student_Name', 'Exam_Number', 'Student_Number', 'Gender'],
  sampleRow: {
    Student_Name: 'أحمد محمد علي',
    Exam_Number: 'EXAM-1001',
    Student_Number: 'STD-1001',
    Gender: 'Male',
  },
};

export const TEACHERS_TEMPLATE_DEF: ExcelTemplateDefinition = {
  filename: 'SchoolHub_Teachers_Template.xlsx',
  sheetName: 'Teachers_Data',
  instructionsSheetName: 'Instructions_تعليمات',
  instructions: [
    'تعليمات استخدام قالب استيراد الأساتذة في SchoolHub:',
    '1. لا تقم بتغيير أسماء الأعمدة في ورقة البيانات (Teachers_Data).',
    '2. حقل اسم الأستاذ (Full_Name) إلزامي.',
    '3. الحقول الاختيارية: Employee_Code, Specialization, Phone, Email, Department.',
    '4. البريد الإلكتروني يجب أن يكون فريداً لكل معلم.',
  ],
  headers: ['Full_Name', 'Employee_Code', 'Specialization', 'Phone', 'Email', 'Department'],
  sampleRow: {
    Full_Name: 'د. خالد عبد الله',
    Employee_Code: 'TCH-201',
    Specialization: 'الرياضيات التطبيقية',
    Phone: '+966 50 123 4567',
    Email: 'khaled.abdullah@schoolhub.edu',
    Department: 'قسم العلوم والرياضيات',
  },
};

export const PARENTS_TEMPLATE_DEF: ExcelTemplateDefinition = {
  filename: 'SchoolHub_Parents_Template.xlsx',
  sheetName: 'Parents_Data',
  instructionsSheetName: 'Instructions_تعليمات',
  instructions: [
    'تعليمات استخدام قالب استيراد أولياء الأمور في SchoolHub:',
    '1. لا تقم بتغيير أسماء الأعمدة في ورقة البيانات (Parents_Data).',
    '2. حقل اسم ولي الأمر (Parent_Name) إلزامي.',
    '3. الحقول الاختيارية: Phone, Email, Student_Identifier (الرقم الطلابي أو الرقم الامتحاني للطالب المراد ربطه).',
    '4. لربط ولي الأمر بأكثر من طالب، أدخل الرقم الطلابي مفصولاً بفاصلة (,) أو أنشئ سطراً منفصلاً لكل طالب.',
  ],
  headers: ['Parent_Name', 'Phone', 'Email', 'Student_Identifier'],
  sampleRow: {
    Parent_Name: 'محمد علي (ولي أمر)',
    Phone: '+966 50 987 6543',
    Email: 'parent.mohamed@schoolhub.edu',
    Student_Identifier: 'STD-1001',
  },
};

export function generateExcelTemplateBuffer(def: ExcelTemplateDefinition): Buffer {
  const wb = XLSX.utils.book_new();

  // 1. Data Sheet
  const dataWsData = [
    def.headers,
    Object.values(def.sampleRow),
  ];
  const dataWs = XLSX.utils.aoa_to_sheet(dataWsData);

  // Set column widths
  dataWs['!cols'] = def.headers.map(() => ({ wch: 25 }));

  XLSX.utils.book_append_sheet(wb, dataWs, def.sheetName);

  // 2. Instructions Sheet
  const instWsData = def.instructions.map((line) => [line]);
  const instWs = XLSX.utils.aoa_to_sheet(instWsData);
  instWs['!cols'] = [{ wch: 80 }];
  XLSX.utils.book_append_sheet(wb, instWs, def.instructionsSheetName);

  const out = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
  return out as Buffer;
}

export const MAX_EXCEL_IMPORT_ROWS = 2000;

export function parseExcelWorkbookBuffer(
  buffer: Buffer,
  options?: { maxRows?: number },
): Record<string, unknown>[] {
  const maxRows = options?.maxRows ?? MAX_EXCEL_IMPORT_ROWS;
  const wb = XLSX.read(buffer, { type: 'buffer', cellText: false, cellDates: true });
  const firstSheetName =
    wb.SheetNames.find((name) => !name.toLowerCase().includes('instruction')) ?? wb.SheetNames[0];
  if (!firstSheetName) {
    throw new Error('No worksheets found in uploaded Excel file');
  }
  const ws = wb.Sheets[firstSheetName];
  if (!ws) {
    throw new Error('Worksheet is empty');
  }
  const json = XLSX.utils.sheet_to_json<Record<string, unknown>>(ws, { defval: '' });
  if (json.length > maxRows) {
    throw new Error(`Excel file exceeds maximum allowed row limit (${maxRows})`);
  }
  return json;
}
