import * as XLSX from 'xlsx';

export interface ExcelTemplateDefinition {
  filename: string;
  sheetName: string;
  instructionsSheetName: string;
  instructions: string[];
  headers: string[];
  sampleRow: Record<string, unknown>;
}

export const COMPLETE_USERS_TEMPLATE_DEF: ExcelTemplateDefinition = {
  filename: 'SchoolHub_Complete_Users_Template.xlsx',
  sheetName: 'Users_Data',
  instructionsSheetName: 'Instructions_تعليمات',
  instructions: [
    '=== SchoolHub Complete User Import Template & Instructions ===',
    '=== تعليمات واستخدام قالب استيراد المستخدمين الشامل في SchoolHub ===',
    '',
    '1. MANDATORY FIELDS (الحقول الإلزامية الأربعة):',
    '   - Full_Name (الاسم الثلاثي): Full three-part name of the user (Required).',
    '   - Password (كلمة المرور): Secure login password, minimum 8 characters (Required).',
    '   - Role (الصفة): Account role, must be one of: admin, teacher, student, parent (Required).',
    '   - Phone (الهاتف): Contact telephone number (Required).',
    '',
    '2. OPTIONAL FIELDS (الحقول الاختيارية):',
    '   - Email (البريد الإلكتروني): Optional; if left blank, a unique secure email is auto-generated.',
    '   - Username (اسم المستخدم): Optional; if left blank, a unique username is auto-generated.',
    '   - Code_Or_Identifier (الرقم الوظيفي أو الطلابي): Optional student or employee code.',
    '',
    '3. IMPORTANT NOTES (تنبيهات هامة):',
    '   - Do not alter column header names in the data sheet.',
    '   - Text formatting is preserved for numbers and codes.',
  ],
  headers: [
    'Full_Name',
    'Password',
    'Role',
    'Phone',
    'Email',
    'Username',
    'Code_Or_Identifier',
  ],
  sampleRow: {
    Full_Name: 'أحمد محمد العلي',
    Password: 'SecurePassword123!',
    Role: 'student',
    Phone: '+966 50 123 4567',
    Email: 'ahmed.ali@schoolhub.edu',
    Username: 'ahmed.ali',
    Code_Or_Identifier: 'STD-1001',
  },
};

export const ADMIN_TEMPLATE_DEF: ExcelTemplateDefinition = {
  filename: 'SchoolHub_Admin_Template.xlsx',
  sheetName: 'Admins_Data',
  instructionsSheetName: 'Instructions_تعليمات',
  instructions: [
    '=== SchoolHub Admin Account Import Template ===',
    '1. Required fields: Full_Name, Password, Role (admin), Phone.',
    '2. Optional fields: Email, Username.',
    '3. Admin account creation requires administrator authorization.',
  ],
  headers: ['Full_Name', 'Password', 'Role', 'Phone', 'Email', 'Username'],
  sampleRow: {
    Full_Name: 'سارة خالد المنصور',
    Password: 'AdminSecurePassword!99',
    Role: 'admin',
    Phone: '+966 50 999 8888',
    Email: 'sara.admin@schoolhub.edu',
    Username: 'sara.admin',
  },
};

export const TEACHERS_TEMPLATE_DEF: ExcelTemplateDefinition = {
  filename: 'SchoolHub_Teachers_Template.xlsx',
  sheetName: 'Teachers_Data',
  instructionsSheetName: 'Instructions_تعليمات',
  instructions: [
    '=== SchoolHub Teachers Import Template ===',
    '1. Required fields: Full_Name, Password, Role (teacher), Phone.',
    '2. Optional fields: Employee_Code, Specialization, Email, Username.',
  ],
  headers: ['Full_Name', 'Password', 'Role', 'Phone', 'Employee_Code', 'Specialization', 'Email'],
  sampleRow: {
    Full_Name: 'د. خالد عبد الله',
    Password: 'TeacherPassword123!',
    Role: 'teacher',
    Phone: '+966 50 123 4567',
    Employee_Code: 'TCH-201',
    Specialization: 'الرياضيات التطبيقية',
    Email: 'khaled.abdullah@schoolhub.edu',
  },
};

export const PARENTS_TEMPLATE_DEF: ExcelTemplateDefinition = {
  filename: 'SchoolHub_Parents_Template.xlsx',
  sheetName: 'Parents_Data',
  instructionsSheetName: 'Instructions_تعليمات',
  instructions: [
    '=== SchoolHub Parents Import Template ===',
    '1. Required fields: Full_Name, Password, Role (parent), Phone.',
    '2. Optional fields: Email, Student_Identifier (linked student code/ID).',
    '3. Multiple students can be linked using comma separation in Student_Identifier.',
  ],
  headers: ['Full_Name', 'Password', 'Role', 'Phone', 'Email', 'Student_Identifier'],
  sampleRow: {
    Full_Name: 'محمد علي (ولي أمر)',
    Password: 'ParentPassword123!',
    Role: 'parent',
    Phone: '+966 50 987 6543',
    Email: 'parent.mohamed@schoolhub.edu',
    Student_Identifier: 'STD-1001',
  },
};

export const STUDENTS_TEMPLATE_DEF: ExcelTemplateDefinition = {
  filename: 'SchoolHub_Students_Template.xlsx',
  sheetName: 'Students_Data',
  instructionsSheetName: 'Instructions_تعليمات',
  instructions: [
    '=== SchoolHub Students Import Template ===',
    '1. Required fields: Full_Name, Password, Role (student), Phone, Student_Number.',
    '2. Optional fields: Gender, Email, Username.',
  ],
  headers: ['Full_Name', 'Password', 'Role', 'Phone', 'Student_Number', 'Gender', 'Email'],
  sampleRow: {
    Full_Name: 'أحمد محمد علي',
    Password: 'StudentPassword123!',
    Role: 'student',
    Phone: '+966 50 111 2222',
    Student_Number: 'STD-1001',
    Gender: 'Male',
    Email: 'ahmed.student@schoolhub.edu',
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
  dataWs['!cols'] = def.headers.map(() => ({ wch: 30 }));

  XLSX.utils.book_append_sheet(wb, dataWs, def.sheetName);

  // 2. Instructions Sheet
  const instWsData = def.instructions.map((line) => [line]);
  const instWs = XLSX.utils.aoa_to_sheet(instWsData);
  instWs['!cols'] = [{ wch: 90 }];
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
