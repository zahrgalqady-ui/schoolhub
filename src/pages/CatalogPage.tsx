import { BookOpen, CalendarDays, Users, Smartphone, Monitor, Server, CheckCircle2, ArrowRight, Cpu, FileSpreadsheet, MessageSquare } from 'lucide-react';
import { useNavigate } from 'react-router-dom';

export function SchoolHubCatalog() {
  const navigate = useNavigate();

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 p-6 md:p-12 font-sans dir-rtl">
      {/* Top Navigation bar with Back to Main Menu button */}
      <div className="max-w-4xl mx-auto mb-6 flex items-center justify-between">
        <button
          type="button"
          onClick={() => navigate('/')}
          className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white font-semibold text-sm transition-colors shadow-lg shadow-blue-600/20 cursor-pointer"
        >
          <ArrowRight className="w-4 h-4 rtl:rotate-180" />
          <span>الرجوع للقائمة الرئيسية</span>
        </button>
        <span className="text-xs text-slate-400 font-mono">SchoolHub EduPage 2026/2027</span>
      </div>

      {/* Cover / Header */}
      <div className="max-w-4xl mx-auto bg-gradient-to-br from-blue-900 via-indigo-950 to-slate-900 border border-blue-800/50 rounded-3xl p-8 md:p-12 shadow-2xl relative overflow-hidden mb-10">
        <div className="absolute top-0 right-0 w-96 h-96 bg-blue-500/10 rounded-full blur-3xl pointer-events-none"></div>
        <div className="flex items-center gap-3 mb-6">
          <div className="w-12 h-12 rounded-2xl bg-blue-600 flex items-center justify-center shadow-lg shadow-blue-500/30">
            <BookOpen className="w-6 h-6 text-white" />
          </div>
          <div>
            <span className="text-xs uppercase tracking-widest text-blue-400 font-semibold">كتالوج النظام الرسمي والدليل الشامل</span>
            <h1 className="text-3xl md:text-5xl font-extrabold tracking-tight text-white">SchoolHub / EduPage</h1>
          </div>
        </div>
        <p className="text-slate-300 text-lg md:text-xl max-w-2xl leading-relaxed mb-8">
          منظومة الإدارة المدرسية الذكية المتكاملة: أتمتة الجداول، تتبع الحضور والدروس، إدارة الصلاحيات متعددة الأدوار، ومساعد الذكاء الاصطناعي للعمليات الأكاديمية.
        </p>
        <div className="flex flex-wrap gap-4 text-sm font-medium">
          <span className="px-4 py-2 rounded-xl bg-blue-500/20 text-blue-300 border border-blue-500/30 flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 text-blue-400" /> دعم ثنائي اللغة (عربي / إنجليزي)
          </span>
          <span className="px-4 py-2 rounded-xl bg-emerald-500/20 text-emerald-300 border border-emerald-500/30 flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 text-emerald-400" /> جاهز للعمل دون إنترنت (PWA Offline)
          </span>
        </div>
      </div>

      {/* Main Content Sections */}
      <div className="max-w-4xl mx-auto space-y-10">
        
        {/* Section 1: Overview & Methodology */}
        <section className="bg-slate-900/80 border border-slate-800 rounded-2xl p-8 shadow-xl">
          <h2 className="text-2xl font-bold text-white mb-4 flex items-center gap-3">
            <span className="w-8 h-8 rounded-lg bg-blue-600/20 text-blue-400 flex items-center justify-center text-sm font-mono">01</span>
            منهجية النظام وفلسفة التصميم
          </h2>
          <p className="text-slate-300 leading-relaxed mb-4">
            يُعد <strong>SchoolHub</strong> منصة تعليمية رقمية متكاملة مصممة خصيصاً لإحداث نقلة نوعية في أتمتة المدارس وإدارة الموارد التعليمية. تعتمد منهجية النظام على <strong>التكامل الشامل (All-in-One)</strong> و<strong>الفصل الصارم للصلاحيات (RBAC)</strong>، حيث يربط النظام بين الإدارة المدرسية، المعلمين، الطلاب، وأولياء الأمور في بيئة عمل رقمية آمنة وموثوقة مدعومة بمحرك قواعد بيانات قوي.
          </p>
          <p className="text-slate-400 text-leading leading-relaxed">
            يهدف النظام إلى القضاء على البيروقراطية الورقية، تقليل الأخطاء البشرية في الجداول والغياب، وتوفير رؤى تحليلية فورية لصناع القرار وأولياء الأمور لمتابعة المسيرة التعليمية للعام الدراسي 2026/2027.
          </p>
        </section>

        {/* Section 2: Core Tasks & Functions */}
        <section className="bg-slate-900/80 border border-slate-800 rounded-2xl p-8 shadow-xl">
          <h2 className="text-2xl font-bold text-white mb-6 flex items-center gap-3">
            <span className="w-8 h-8 rounded-lg bg-blue-600/20 text-blue-400 flex items-center justify-center text-sm font-mono">02</span>
            مهام ووظائف النظام الأساسية
          </h2>
          <div className="grid md:grid-cols-2 gap-6">
            <div className="p-5 rounded-xl bg-slate-800/50 border border-slate-700/50">
              <CalendarDays className="w-8 h-8 text-blue-400 mb-3" />
              <h3 className="text-lg font-semibold text-white mb-2">جداول الحصص الذكية</h3>
              <p className="text-slate-400 text-sm">إنشاء وإدارة الجداول الأسبوعية عبر سحب وإفلات الحصص مع الكشف الفوري والذكي عن التعارضات (للمعلمين، القاعات الدراسية، والفصول).</p>
            </div>
            <div className="p-5 rounded-xl bg-slate-800/50 border border-slate-700/50">
              <Users className="w-8 h-8 text-emerald-400 mb-3" />
              <h3 className="text-lg font-semibold text-white mb-2">إدارة الحضور والغياب</h3>
              <p className="text-slate-400 text-sm">تسجيل حضور وغياب الطلاب لكل حصة دراسية مع إحصائيات بيانية وتقارير يومية وشهرية تصل مباشرة لولي الأمر.</p>
            </div>
            <div className="p-5 rounded-xl bg-slate-800/50 border border-slate-700/50">
              <BookOpen className="w-8 h-8 text-amber-400 mb-3" />
              <h3 className="text-lg font-semibold text-white mb-2">الدروس والواجبات المنزلية</h3>
              <p className="text-slate-400 text-sm">توثيق خطط الدروس اليومية، إرسال الواجبات، ورفع المرفقات التعليمية مع تتبع نسب إنجاز الطلاب بدقة.</p>
            </div>
            <div className="p-5 rounded-xl bg-slate-800/50 border border-slate-700/50">
              <MessageSquare className="w-8 h-8 text-purple-400 mb-3" />
              <h3 className="text-lg font-semibold text-white mb-2">المراسلات والإشعارات الفورية</h3>
              <p className="text-slate-400 text-sm">نظام مراسلات داخلية آمن وإعلانات مدرسية عامة وخاصة مع تحديثات فورية وجرس إشعارات ذكي.</p>
            </div>
            <div className="p-5 rounded-xl bg-slate-800/50 border border-slate-700/50">
              <Cpu className="w-8 h-8 text-indigo-400 mb-3" />
              <h3 className="text-lg font-semibold text-white mb-2">المساعد الذكي (Gemini AI)</h3>
              <p className="text-slate-400 text-sm">مساعد ذكاء اصطناعي تفاعلي للإجابة على الاستفسارات الأكاديمية، تحليل الجداول، واقتراح خطط الحصص البديلة.</p>
            </div>
            <div className="p-5 rounded-xl bg-slate-800/50 border border-slate-700/50">
              <FileSpreadsheet className="w-8 h-8 text-rose-400 mb-3" />
              <h3 className="text-lg font-semibold text-white mb-2">الاستيراد والتصدير بالجملة</h3>
              <p className="text-slate-400 text-sm">استيراد بيانات المعلمين والطلاب والمواد عبر ملفات Excel / CSV مع إمكانية تصدير التقارير بكل سهولة.</p>
            </div>
          </div>
        </section>

        {/* Section 3: Roles & Permissions */}
        <section className="bg-slate-900/80 border border-slate-800 rounded-2xl p-8 shadow-xl">
          <h2 className="text-2xl font-bold text-white mb-6 flex items-center gap-3">
            <span className="w-8 h-8 rounded-lg bg-blue-600/20 text-blue-400 flex items-center justify-center text-sm font-mono">03</span>
            نموذج الأدوار والصلاحيات (RBAC)
          </h2>
          <div className="space-y-4">
            <div className="flex items-start gap-4 p-4 rounded-xl bg-slate-800/40 border border-slate-700/40">
              <span className="px-3 py-1 bg-blue-500/20 text-blue-300 font-bold rounded-lg text-xs mt-1">مدير النظام</span>
              <div>
                <h4 className="text-white font-semibold">Admin (الإدارة العليا)</h4>
                <p className="text-slate-400 text-sm">صلاحيات كاملة لإدارة الهيكل المدرسي، إعداد العام الدراسي، إدارة المعلمين والطلاب، توزيع الحصص، ومراقبة النظام.</p>
              </div>
            </div>
            <div className="flex items-start gap-4 p-4 rounded-xl bg-slate-800/40 border border-slate-700/40">
              <span className="px-3 py-1 bg-emerald-500/20 text-emerald-300 font-bold rounded-lg text-xs mt-1">المعلم</span>
              <div>
                <h4 className="text-white font-semibold">Teacher (الهيئة التعليمية)</h4>
                <p className="text-slate-400 text-sm">إدارة الجداول الخاصة، رصد الحضور والغياب للفصول المسندة، إضافة الدروس والواجبات، والتواصل مع أولياء الأمور.</p>
              </div>
            </div>
            <div className="flex items-start gap-4 p-4 rounded-xl bg-slate-800/40 border border-slate-700/40">
              <span className="px-3 py-1 bg-purple-500/20 text-purple-300 font-bold rounded-lg text-xs mt-1">الطالب</span>
              <div>
                <h4 className="text-white font-semibold">Student (المتعلمون)</h4>
                <p className="text-slate-400 text-sm">استعراض الجدول الأسبوعي الشخصي، الاطلاع على الواجبات والدروس اليومية، وتلقي الإشعارات والرسائل الموجهة.</p>
              </div>
            </div>
            <div className="flex items-start gap-4 p-4 rounded-xl bg-slate-800/40 border border-slate-700/40">
              <span className="px-3 py-1 bg-amber-500/20 text-amber-300 font-bold rounded-lg text-xs mt-1">ولي الأمر</span>
              <div>
                <h4 className="text-white font-semibold">Parent (أولياء الأمور)</h4>
                <p className="text-slate-400 text-sm">متابعة حضور وغياب الأبناء، متابعة الواجبات والجداول المدرسية، والتواصل المباشر مع معلمي المدرسة.</p>
              </div>
            </div>
          </div>
        </section>

        {/* Section 4: Technical Methodology & Platforms */}
        <section className="bg-slate-900/80 border border-slate-800 rounded-2xl p-8 shadow-xl">
          <h2 className="text-2xl font-bold text-white mb-6 flex items-center gap-3">
            <span className="w-8 h-8 rounded-lg bg-blue-600/20 text-blue-400 flex items-center justify-center text-sm font-mono">04</span>
            البنية التقنية ومنهجية التشغيل
          </h2>
          <div className="grid md:grid-cols-3 gap-4 mb-6">
            <div className="p-5 rounded-xl bg-slate-800/50 text-center border border-slate-700/50">
              <Monitor className="w-10 h-10 text-blue-400 mx-auto mb-3" />
              <h4 className="font-bold text-white mb-1">الويب (Web PWA)</h4>
              <p className="text-xs text-slate-400">متصفحات الإنترنت الحديثة مع دعم العمل دون إنترنت والتخزين الآمن.</p>
            </div>
            <div className="p-5 rounded-xl bg-slate-800/50 text-center border border-slate-700/50">
              <Smartphone className="w-10 h-10 text-emerald-400 mx-auto mb-3" />
              <h4 className="font-bold text-white mb-1">الهواتف الذكية</h4>
              <p className="text-xs text-slate-400">دعم التشغيل الأصلي عبر تطبيقات الهواتف المحمولة.</p>
            </div>
            <div className="p-5 rounded-xl bg-slate-800/50 text-center border border-slate-700/50">
              <Server className="w-10 h-10 text-purple-400 mx-auto mb-3" />
              <h4 className="font-bold text-white mb-1">الخادم الخلفي</h4>
              <p className="text-xs text-slate-400">Express + PostgreSQL آمن مع مزامنة زمنية دقيقة (Asia/Riyadh).</p>
            </div>
          </div>
          <p className="text-slate-400 text-sm leading-relaxed">
            يعتمد النظام على معمارية حديثة تفصل بين واجهة المستخدم المتجاوبة والمكتوبة بتقنية React وTailwind CSS، وبين خادم خلفي عالي الأداء مع طبقة حماية صارمة ومصادقة مشفرة (HttpOnly Cookies & HMAC).
          </p>
        </section>

        {/* Bottom Back Button */}
        <div className="text-center pt-6 pb-12 flex flex-col items-center gap-4">
          <button
            type="button"
            onClick={() => navigate('/')}
            className="inline-flex items-center gap-2 px-6 py-3 rounded-xl bg-blue-600 hover:bg-blue-700 text-white font-bold text-base transition-colors shadow-xl shadow-blue-600/30 cursor-pointer"
          >
            <ArrowRight className="w-5 h-5 rtl:rotate-180" />
            <span>الرجوع للقائمة الرئيسية</span>
          </button>
          <p className="text-slate-500 text-sm">SchoolHub © 2026 — جميع الحقوق محفوظة للعام الدراسي 2026/2027</p>
        </div>

      </div>
    </div>
  );
}

export default SchoolHubCatalog;
