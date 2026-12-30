/**
 * Default Mock Data & Constants for Wedding Live Operations Lab
 * Strictly local prototype data — no external DB or backend.
 */
window.WeddingLabData = (function () {
  const DEPARTMENTS = [
    { id: 'gate', name: 'البوابة والباركود', icon: '🎟️' },
    { id: 'hospitality', name: 'الضيافة والقهوة', icon: '☕' },
    { id: 'vip', name: 'المجلس وكبار الشخصيات', icon: '👑' },
    { id: 'dining', name: 'صالة الطعام', icon: '🍽️' },
    { id: 'photo', name: 'التصوير', icon: '📸' }
  ];

  const HOSTS = [
    { id: 'h1', name: 'سعد الدوسري', departmentId: 'gate', role: 'مشرف البوابة الرئيسية' },
    { id: 'h2', name: 'خالد الشمري', departmentId: 'gate', role: 'مسؤول مسح الباركود' },
    { id: 'h3', name: 'فهد العتيبي', departmentId: 'hospitality', role: 'رئيس فريق القهوة والبخور' },
    { id: 'h4', name: 'عبدالله القحطاني', departmentId: 'hospitality', role: 'مضيف ضيافة القاعة' },
    { id: 'h5', name: 'ناصر الحربي', departmentId: 'vip', role: 'مرافق كبار الشخصيات' },
    { id: 'h6', name: 'سلطان العنزي', departmentId: 'vip', role: 'مشرف المجلس الخاص' },
    { id: 'h7', name: 'تركي المطيري', departmentId: 'dining', role: 'مشرف بوفيه العشاء' },
    { id: 'h8', name: 'ماجد السبيعي', departmentId: 'dining', role: 'منسق صالة الطعام' },
    { id: 'h9', name: 'عمر الزهراني', departmentId: 'photo', role: 'المصور الرئيسي' },
    { id: 'h10', name: 'راشد الغامدي', departmentId: 'photo', role: 'مصور الفيديو والدرون' }
  ];

  const QUICK_PRESETS = [
    {
      id: 'p1',
      label: 'جهزوا البخور',
      icon: '💨',
      targetType: 'department',
      targetId: 'hospitality',
      priority: 'urgent',
      message: 'الرجاء تجهيز مباخر العود وتمريرها في القاعة الرئيسية والمجلس فوراً.'
    },
    {
      id: 'p2',
      label: 'ارفعوا القهوة',
      icon: '☕',
      targetType: 'department',
      targetId: 'hospitality',
      priority: 'normal',
      message: 'تجديد دلال القهوة العربية والتمر وتوزيعها على الصفوف الأمامية.'
    },
    {
      id: 'p3',
      label: 'افتحوا باب العشاء',
      icon: '🍽️',
      targetType: 'department',
      targetId: 'dining',
      priority: 'urgent',
      message: 'فتح أبواب صالة الطعام والبوفيه الآن واستقبال الضيوف بانتظام.'
    },
    {
      id: 'p4',
      label: 'نداء طوارئ عند البوابة',
      icon: '🚨',
      targetType: 'department',
      targetId: 'gate',
      priority: 'emergency',
      message: 'نداء طوارئ: ازدحام عند البوابة الرئيسية — يرجى فتح المسار الإضافي فوراً!'
    },
    {
      id: 'p5',
      label: 'بدء الزفة',
      icon: '✨',
      targetType: 'all',
      targetId: null,
      priority: 'urgent',
      message: 'الاستعداد التام لبدء الزفة الآن: خفض الإضاءة، جاهزية التصوير، وتنظيم الممر.'
    },
    {
      id: 'p6',
      label: 'استقبال كبار الشخصيات',
      icon: '👑',
      targetType: 'department',
      targetId: 'vip',
      priority: 'urgent',
      message: 'وصول ضيوف كبار الشخصيات — يرجى التواجد عند المدخل الخاص ومرافقتهم للمجلس.'
    }
  ];

  const DEFAULT_TIMELINE = [
    {
      id: 'm1',
      time: '7:30 م',
      title: 'فتح البوابات والاستقبال',
      guestDescription: 'الترحيب بالضيوف الكرام في البهو الرئيسي وتقديم التمر والقهوة الترحيبية.',
      staffPrepNote: 'قبل 15 دقيقة (7:15 م): التأكد من جاهزية أجهزة مسح الباركود، شحن الأجهزة، وتوزيع المضيفين على المسارين.',
      leadDepartmentId: 'gate',
      status: 'completed',
      suggestion: {
        prompt: 'تم فتح البوابات — هل تود إرسال تأكيد جاهزية لقسم البوابة والباركود؟',
        targetType: 'department',
        targetId: 'gate',
        priority: 'normal',
        message: 'بدأت مرحلة فتح البوابات والاستقبال — يرجى الترحيب بالضيوف وتسهيل مسح الباركود.'
      }
    },
    {
      id: 'm2',
      time: '8:00 م',
      title: 'استقبال كبار الشخصيات',
      guestDescription: 'استقبال الوجهاء وكبار الضيوف في المجلس الخاص.',
      staffPrepNote: 'قبل 15 دقيقة (7:45 م): تجهيز المجلس الخاص، إشعال العود الفاخر، وتواجد مرافقي كبار الشخصيات عند المدخل.',
      leadDepartmentId: 'vip',
      status: 'completed',
      suggestion: {
        prompt: 'بدأت فقرة كبار الشخصيات — إرسال تنبيه لقسم المجلس وكبار الشخصيات؟',
        targetType: 'department',
        targetId: 'vip',
        priority: 'urgent',
        message: 'بدء استقبال كبار الشخصيات — يرجى التواجد الفوري وتجهيز ضيافة المجلس الخاص.'
      }
    },
    {
      id: 'm3',
      time: '8:45 م',
      title: 'القهوة العربية والبخور',
      guestDescription: 'جولة القهوة العربية الأصيلة وتطييب الضيوف بأفخر أنواع العود والبخور.',
      staffPrepNote: 'قبل 15 دقيقة (8:30 م): تسخين الفحم وتجهيز 6 مباخر عود وتجديد جميع دلال القهوة العربية.',
      leadDepartmentId: 'hospitality',
      status: 'active',
      suggestion: {
        prompt: 'حان وقت القهوة والبخور — إرسال أمر مباشر لقسم الضيافة والقهوة؟',
        targetType: 'department',
        targetId: 'hospitality',
        priority: 'urgent',
        message: 'حان وقت جولة القهوة والبخور الرئيسية — يرجى البدء فوراً من المجلس ثم القاعة.'
      }
    },
    {
      id: 'm4',
      time: '9:30 م',
      title: 'العرضة النجدية / الزفة',
      guestDescription: 'فقرة العرضة التراثية وزفة العريس وسط ترحيب الأهل والأحبة.',
      staffPrepNote: 'قبل 15 دقيقة (9:15 م): إخلاء الممر الرئيسي، تنسيق دخول فرقة العرضة، وتمركز فريق التصوير في الزوايا المعتمدة.',
      leadDepartmentId: 'photo',
      status: 'upcoming',
      suggestion: {
        prompt: 'حان وقت العرضة والزفة — إرسال تعميم عاجل لجميع الأقسام؟',
        targetType: 'all',
        targetId: null,
        priority: 'urgent',
        message: 'بدأت فقرة العرضة والزفة الآن — يرجى التزام المواقع وتنظيم الممر الرئيسي وتغطية التصوير.'
      }
    },
    {
      id: 'm5',
      time: '10:15 م',
      title: 'فتح بوفيه العشاء',
      guestDescription: 'دعوة الضيوف الكرام لتناول طعام العشاء في صالة الضيافة.',
      staffPrepNote: 'قبل 15 دقيقة (10:00 م): كشف السخانات، مراجعة جاهزية الطاولات، وفتح الأبواب الجانبية لمنع التزاحم.',
      leadDepartmentId: 'dining',
      status: 'upcoming',
      suggestion: {
        prompt: 'حان وقت العشاء — إرسال أمر فتح البوفيه لقسم صالة الطعام؟',
        targetType: 'department',
        targetId: 'dining',
        priority: 'urgent',
        message: 'حان وقت العشاء الآن — يرجى فتح أبواب صالة الطعام وتوجيه الضيوف نحو البوفيه.'
      }
    },
    {
      id: 'm6',
      time: '11:30 م',
      title: 'التوديع والختام',
      guestDescription: 'توديع الضيوف وتوزيع الهدايا التذكارية مع أطيب التمنيات.',
      staffPrepNote: 'قبل 15 دقيقة (11:15 م): تجهيز طاولة التوزيعات عند البوابة وتنسيق حركة خروج السيارات مع خدمة صف السيارات.',
      leadDepartmentId: 'gate',
      status: 'upcoming',
      suggestion: {
        prompt: 'بدأت فقرة الختام — إرسال تنبيه التوديع لقسم البوابة والباركود؟',
        targetType: 'department',
        targetId: 'gate',
        priority: 'normal',
        message: 'بدء فقرة التوديع والختام — يرجى تجهيز التوزيعات وتنظيم خروج الضيوف بسلاسة.'
      }
    }
  ];

  function createInitialState() {
    const now = Date.now();
    return {
      version: 1,
      attendance: {
        current: 340,
        capacity: 500,
        alert80Dismissed: false
      },
      timeline: JSON.parse(JSON.stringify(DEFAULT_TIMELINE)),
      hosts: JSON.parse(JSON.stringify(HOSTS)),
      commands: [
        {
          id: 'cmd-init-2',
          message: 'الرجاء تمرير البخور في المجلس الخاص والصفوف الأمامية قبل بدء العرضة.',
          targetType: 'department',
          targetId: 'hospitality',
          priority: 'urgent',
          createdAt: now - 1000 * 60 * 6,
          recipients: {
            h3: { status: 'acknowledged', ackAt: now - 1000 * 60 * 4, doneAt: null },
            h4: { status: 'pending', ackAt: null, doneAt: null }
          }
        },
        {
          id: 'cmd-init-1',
          message: 'التأكد من جاهزية الكاميرات والإضاءة قبل دخول كبار الشخصيات.',
          targetType: 'department',
          targetId: 'photo',
          priority: 'normal',
          createdAt: now - 1000 * 60 * 24,
          recipients: {
            h9: { status: 'completed', ackAt: now - 1000 * 60 * 22, doneAt: now - 1000 * 60 * 15 },
            h10: { status: 'completed', ackAt: now - 1000 * 60 * 21, doneAt: now - 1000 * 60 * 14 }
          }
        }
      ],
      activeSuggestion: null,
      lastEvent: null,
      updatedAt: now
    };
  }

  return {
    DEPARTMENTS,
    HOSTS,
    QUICK_PRESETS,
    DEFAULT_TIMELINE,
    createInitialState
  };
})();
