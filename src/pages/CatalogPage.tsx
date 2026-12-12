import { BookOpen, CalendarDays, Users, ShieldCheck, Smartphone, Monitor, Server, CheckCircle2 } from 'lucide-react';

export function SchoolHubCatalog() {
  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 p-6 md:p-12 font-sans dir-rtl">
      {/* Cover / Header */}
      <div className="max-w-4xl mx-auto bg-gradient-to-br from-blue-900 via-indigo-950 to-slate-900 border border-blue-800/50 rounded-3xl p-8 md:p-12 shadow-2xl relative overflow-hidden mb-10">
        <div className="absolute top-0 right-0 w-96 h-96 bg-blue-500/10 rounded-full blur-3xl pointer-events-none"></div>
        <div className="flex items-center gap-3 mb-6">
          <div className="w-12 h-12 rounded-2xl bg-blue-600 flex items-center justify-center shadow-lg shadow-blue-500/30">
            <BookOpen className="w-6 h-6 text-white" />
          </div>
          <div>
            <span className="text-xs uppercase tracking-widest text-blue-400 font-semibold">كتالوج النظام الرسمي</span>
            <h1 className="text-3xl md:text-5xl font-extrabold tracking-tight text-white">SchoolHub</h1>
          </div>
        </div>
        <p className="text-slate-300 text-lg md:text-xl max-w-2xl leading-relaxed mb-8">
          النظام المتكامل لإدارة المدارس، الحصص الدراسية، الجداول الأسبوعية الذكية، سجلات الحضور، والمراسلات المتعددة الأدوار.
        </p>
        <div className="flex flex-wrap gap-4 text-sm font-medium">
          <span className="px-4 py-2 rounded-xl bg-blue-500/20 text-blue-300 border border-blue-500/30 flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 text-blue-400" /> إنسيابي ومتعدد اللغات (عربي/إنجليزي)
          </span>
          <span className="px-4 py-2 rounded-xl bg-emerald-500/20 text-emerald-300 border border-emerald-500/30 flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 text-emerald-400" /> متوافق مع الويب والهواتف وسطح المكتب
          </span>
        </div>
      </div>

      {/* Main Content Sections */}
      <div className="max-w-4xl mx-auto space-y-10">
        
        {/* Section 1: Overview */}
        <section className="bg-slate-900/80 border border-slate-800 rounded-2xl p-8 shadow-xl">
          <h2 className="text-2xl font-bold text-white mb-4 flex items-center gap-3">
            <span className="w-8 h-8 rounded-lg bg-blue-600/20 text-blue-400 flex items-center justify-center text-sm">01</span>
            نبذة عن النظام
          </h2>
          <p className="text-slate-300 leading-relaxed mb-4">
            يُعد <strong>SchoolHub</strong> منصة تعليمية رقمية متكاملة مصممة خصيصاً لتنظيم العمليات المدرسية بكفاءة عالية. يربط النظام بين الإدارة المدرسية، المعلمين، الطلاب، وأولياء الأمور في بيئة عمل سحابية آمنة وموثوقة مدعومة بقاعدة بيانات PostgreSQL.
          </p>
        </section>

        {/* Section 2: Core Modules */}
        <section className="bg-slate-900/80 border border-slate-800 rounded-2xl p-8 shadow-xl">
          <h2 className="text-2xl font-bold text-white mb-6 flex items-center gap-3">
            <span className="w-8 h-8 rounded-lg bg-blue-600/20 text-blue-400 flex items-center justify-center text-sm">02</span>
            الوحدات والخصائص الرئيسية
          </h2>
          <div className="grid md:grid-cols-2 gap-6">
            <div className="p-5 rounded-xl bg-slate-800/50 border border-slate-700/50">
              <CalendarDays className="w-8 h-8 text-blue-400 mb-3" />
              <h3 className="text-lg font-semibold text-white mb-2">جداول الحصص الذكية</h3>
              <p className="text-slate-400 text-sm">إنشاء وإدارة الجداول الأسبوعية عبر سحب وافلات الحصص مع الكشف الفوري عن التعارضات (للمعلمين، القاعات، والفصول).</p>
            </div>
            <div className="p-5 rounded-xl bg-slate-800/50 border border-slate-700/50">
              <Users className="w-8 h-8 text-emerald-400 mb-3" />
              <h3 className="text-lg font-semibold text-white mb-2">إدارة الحضور والغياب</h3>
              <p className="text-slate-400 text-sm">تسجيل حضور وغياب الطلاب بشكل جماعي لكل حصة مع إحصائيات فورية وتقارير متابعة لولي الأمر.</p>
            </div>
            <div className="p-5 rounded-xl bg-slate-800/50 border border-slate-700/50">
              <BookOpen className="w-8 h-8 text-amber-400 mb-3" />
              <h3 className="text-lg font-semibold text-white mb-2">الدروس والواجبات</h3>
              <p className="text-slate-400 text-sm">رفع خطط الدروس، الواجبات المنزلية، والمرفقات التعليمية مع إمكانية مشاركتها مع الفصول المستهدفة.</p>
            </div>
            <div className="p-5 rounded-xl bg-slate-800/50 border border-slate-700/50">
              <ShieldCheck className="w-8 h-8 text-purple-400 mb-3" />
              <h3 className="text-lg font-semibold text-white mb-2">المراسلات والإشعارات</h3>
              <p className="text-slate-400 text-sm">نظام مراسلات داخلية وإعلانات مدرسية عامة وخاصة مع تنبيهات فورية وتحديثات كل 15 ثانية.</p>
            </div>
          </div>
        </section>

        {/* Section 3: Roles */}
        <section className="bg-slate-900/80 border border-slate-800 rounded-2xl p-8 shadow-xl">
          <h2 className="text-2xl font-bold text-white mb-6 flex items-center gap-3">
            <span className="w-8 h-8 rounded-lg bg-blue-600/20 text-blue-400 flex items-center justify-center text-sm">03</span>
            الأدوار والصلاحيات (Role-Based Access)
          </h2>
          <div className="space-y-4">
            <div className="flex items-start gap-4 p-4 rounded-xl bg-slate-800/40 border border-slate-700/40">
              <span className="px-3 py-1 bg-blue-500/20 text-blue-300 font-bold rounded-lg text-xs mt-1">مدير النظام</span>
              <div>
                <h4 className="text-white font-semibold">Admin</h4>
                <p className="text-slate-400 text-sm">صلاحيات كاملة لإدارة المستخدمين، الفصول، المعلمين، القاعات، الجداول، وإستيراد البيانات بالجملة عبر CSV.</p>
              </div>
            </div>
            <div className="flex items-start gap-4 p-4 rounded-xl bg-slate-800/40 border border-slate-700/40">
              <span className="px-3 py-1 bg-emerald-500/20 text-emerald-300 font-bold rounded-lg text-xs mt-1">المعلم</span>
              <div>
                <h4 className="text-white font-semibold">Teacher</h4>
                <p className="text-slate-400 text-sm">إدارة الحصص الخاصة به، تسجيل الغياب، إرفاق الواجبات، ومراسلة الطلاب وأولياء الأمور.</p>
              </div>
            </div>
            <div className="flex items-start gap-4 p-4 rounded-xl bg-slate-800/40 border border-slate-700/40">
              <span className="px-3 py-1 bg-purple-500/20 text-purple-300 font-bold rounded-lg text-xs mt-1">الطالب</span>
              <div>
                <h4 className="text-white font-semibold">Student</h4>
                <p className="text-slate-400 text-sm">عرض الجدول الأسبوعي للفصل، استعراض الواجبات والدروس، وتلقي الإشعارات والرسائل.</p>
              </div>
            </div>
            <div className="flex items-start gap-4 p-4 rounded-xl bg-slate-800/40 border border-slate-700/40">
              <span className="px-3 py-1 bg-amber-500/20 text-amber-300 font-bold rounded-lg text-xs mt-1">ولي الأمر</span>
              <div>
                <h4 className="text-white font-semibold">Parent</h4>
                <p className="text-slate-400 text-sm">متابعة حضور الأبناء، جداولهم الدراسية، والاطلاع على الواجبات والمراسلات الخاصة بهم.</p>
              </div>
            </div>
          </div>
        </section>

        {/* Section 4: Platforms */}
        <section className="bg-slate-900/80 border border-slate-800 rounded-2xl p-8 shadow-xl">
          <h2 className="text-2xl font-bold text-white mb-6 flex items-center gap-3">
            <span className="w-8 h-8 rounded-lg bg-blue-600/20 text-blue-400 flex items-center justify-center text-sm">04</span>
            المنصات المدعومة
          </h2>
          <div className="grid md:grid-cols-3 gap-4">
            <div className="p-5 rounded-xl bg-slate-800/50 text-center border border-slate-700/50">
              <Monitor className="w-10 h-10 text-blue-400 mx-auto mb-3" />
              <h4 className="font-bold text-white mb-1">الويب (Web)</h4>
              <p className="text-xs text-slate-400">متصفحات الإنترنت الحديثة مع دعم كامل للغة العربية (RTL).</p>
            </div>
            <div className="p-5 rounded-xl bg-slate-800/50 text-center border border-slate-700/50">
              <Smartphone className="w-10 h-10 text-emerald-400 mx-auto mb-3" />
              <h4 className="font-bold text-white mb-1">الهواتف (Android / iOS)</h4>
              <p className="text-xs text-slate-400">تطبيقات أصلية عبر تقنية Capacitor.</p>
            </div>
            <div className="p-5 rounded-xl bg-slate-800/50 text-center border border-slate-700/50">
              <Server className="w-10 h-10 text-purple-400 mx-auto mb-3" />
              <h4 className="font-bold text-white mb-1">سطح المكتب (macOS)</h4>
              <p className="text-xs text-slate-400">تطبيق مكتبي مستقل عبر Tauri 2.</p>
            </div>
          </div>
        </section>

        {/* Footer info */}
        <div className="text-center text-slate-500 text-sm pt-4 border-t border-slate-800">
          <p>SchoolHub © 2026 — جميع الحقوق محفوظة</p>
          <p className="mt-1">بيانات تجريبية للمدير: <code>admin</code> / <code>SchoolHub2026!</code></p>
        </div>

      </div>
    </div>
  );
}

export default SchoolHubCatalog;
