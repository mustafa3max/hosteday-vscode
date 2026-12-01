const arabicMessages: Readonly<Record<string, string>> = {
  'API Model Generator': 'مولّد نماذج API',
  'This API response is larger than the 1 MiB model generator limit.':
    'حجم استجابة API يتجاوز حد 1 ميبيبايت المسموح به لمولّد النماذج.',
  'Select at least one database table before generating models.':
    'اختر جدولاً واحداً على الأقل قبل توليد النماذج.',
  'A selected table is not part of the current environment.':
    'أحد الجداول المحددة لا ينتمي إلى البيئة الحالية.',
  'No API response is available. Generate models from an API Playground response or paste JSON.':
    'لا تتوفر استجابة API. ولّد النماذج من استجابة API Playground أو الصق JSON.',
  'Enter JSON before generating models.': 'أدخل JSON قبل توليد النماذج.',
  'Quicktype returned an unsafe output filename: {0}':
    'أعاد Quicktype اسم ملف إخراج غير آمن: {0}',
  'A field definition does not belong to the current environment.':
    'تعريف الحقول لا ينتمي إلى البيئة الحالية.',
  'Generating API models with Quicktype ({0})...':
    'جارٍ توليد نماذج API باستخدام Quicktype ({0})...',
  'Generate models before previewing their files.':
    'ولّد النماذج قبل معاينة ملفاتها.',
  'Generated {0} API model file(s).': 'تم توليد {0} من ملفات نماذج API.',
  'Use Output Directory': 'استخدم مجلد الإخراج',
  'Choose an output directory inside the current workspace.':
    'اختر مجلد إخراج داخل مساحة العمل الحالية.',
  'Output Directory must be inside the current workspace.':
    'يجب أن يكون مجلد الإخراج داخل مساحة العمل الحالية.',
  'Data Source': 'مصدر البيانات',
  Environment: 'البيئة',
  'Source Type': 'نوع المصدر',
  'Database Table': 'جدول قاعدة البيانات',
  'JSON Input': 'إدخال JSON',
  'API Response': 'استجابة API',
  'Database Tables': 'جداول قاعدة البيانات',
  'Tables and schema are loaded only from the selected environment.':
    'يتم تحميل الجداول والمخطط من البيئة المحددة فقط.',
  'JSON Extraction Mode': 'وضع استخراج JSON',
  Structure: 'Structure',
  Index: 'Index',
  Show: 'Show',
  Default: 'افتراضي',
  'Fields and types only': 'الحقول والأنواع فقط',
  'List response with pagination': 'استجابة قائمة مع ترقيم الصفحات',
  'Single-record response': 'استجابة سجل واحد',
  'Select one or more tables': 'اختر جدولاً واحداً أو أكثر',
  'Use Ctrl or Command to select multiple tables.':
    'استخدم Ctrl أو Command لاختيار عدة جداول.',
  'Edit fields JSON for table': 'تحرير JSON لحقول الجدول',
  'Table Fields JSON': 'JSON حقول الجدول',
  'Index Response JSON': 'JSON استجابة Index',
  'Show Response JSON': 'JSON استجابة Show',
  'Edit the field definition JSON. Types and nullability are converted to JSON Schema for Quicktype.':
    'حرّر JSON لتعريف الحقول. تُحوّل الأنواع والقيم القابلة لـ null إلى JSON Schema لاستخدامها في Quicktype.',
  'This is an illustrative payload for model generation only. It is not sent to an API.':
    'هذه بيانات توضيحية لتوليد النماذج فقط، ولا تُرسل إلى أي API.',
  'Generate models from the selected table schema only. No API payload is required.':
    'ولّد النماذج من مخطط الجدول المحدد مباشرةً، دون الحاجة إلى استجابة API.',
  'Generate a paginated list response with records in data.data.':
    'ولّد استجابة قائمة مقسّمة إلى صفحات، وتكون السجلات داخل data.data.',
  'Generate a single-record response with the record in data.':
    'ولّد استجابة لسجل واحد، ويكون السجل داخل data.',
  'Relationships available': 'العلاقات المتاحة',
  'No relationship metadata is available for this table.':
    'لا تتوفر بيانات وصفية للعلاقات لهذا الجدول.',
  'Format JSON': 'تنسيق JSON',
  Reset: 'إعادة الضبط',
  'Original JSON restored.': 'تمت استعادة JSON الأصلي.',
  'Invalid field definition JSON: ': 'JSON لتعريف الحقول غير صالح: ',
  'JSON formatted.': 'تم تنسيق JSON.',
  'JSON Source': 'مصدر JSON',
  'Model Settings': 'إعدادات النموذج',
  'Model Name': 'اسم النموذج',
  'Target Language': 'اللغة المستهدفة',
  'Model Type / Architecture': 'نوع النموذج / البنية',
  'Immutable model': 'نموذج غير قابل للتغيير',
  'One file per model': 'ملف مستقل لكل نموذج',
  'Use nullable types': 'استخدم أنواعاً تقبل null',
  'Include available relationships': 'تضمين العلاقات المتاحة',
  'Property Naming': 'تسمية الخصائص',
  'Output Directory': 'مجلد الإخراج',
  'Browse...': 'استعراض...',
  'Path must be inside the current workspace.':
    'يجب أن يكون المسار داخل مساحة العمل الحالية.',
  'Generation Preview': 'معاينة التوليد',
  'Files to be generated': 'الملفات التي سيتم توليدها',
  'Code Preview': 'معاينة الكود',
  'Generate Models': 'توليد النماذج',
  'Review Diff and Apply': 'مراجعة الفروقات والتطبيق',
  'Generate model classes locally with Quicktype and review all file changes before applying them.':
    'ولّد فئات النماذج محلياً باستخدام Quicktype وراجع تغييرات الملفات قبل تطبيقها.',
  'Quicktype is ready.': 'Quicktype جاهز.',
  'Paste an API response here or open this generator from API Playground to transfer the response automatically.':
    'الصق استجابة API هنا أو افتح المولّد من API Playground لنقل الاستجابة تلقائياً.',
  'Paste a JSON object or array to generate models.':
    'الصق كائن JSON أو مصفوفة لتوليد النماذج.',
  'Quicktype default architecture': 'البنية الافتراضية لـ Quicktype',
  'Plain model without serializers': 'نموذج بسيط دون أدوات تسلسل',
  'This language provides one Quicktype model architecture.':
    'توفر هذه اللغة بنية واحدة للنموذج في Quicktype.',
  'Language default': 'الافتراضي للغة',
  'Idiomatic property names': 'أسماء خصائص متوافقة مع اصطلاحات اللغة',
  'Original property names': 'أسماء الخصائص الأصلية',
  Package: 'الحزمة',
  Namespace: 'مساحة الأسماء',
  'Generating models in the Extension Host...':
    'جارٍ توليد النماذج داخل مضيف الإضافة...',
  'Invalid JSON: ': 'JSON غير صالح: ',
  'Opening native Diff preview...': 'جارٍ فتح معاينة Diff في VS Code...',
  'Review the code and file names, then open the VS Code Diff editors before applying.':
    'راجع الكود وأسماء الملفات، ثم افتح محررات Diff في VS Code قبل التطبيق.',
  'Preview cancelled; no files were changed.':
    'أُلغيت المعاينة؛ لم يتم تغيير أي ملف.',
  'Generated files were applied. Use Undo Last Generation to revert safely.':
    'تم تطبيق الملفات المولّدة. استخدم Undo Last Generation للتراجع بأمان.',
  'Unknown database extraction mode.': 'وضع استخراج قاعدة البيانات غير معروف.',
};

export function localizeModelGenerator(
  locale: string,
  message: string,
  ...values: unknown[]
): string {
  const localized =
    locale.toLowerCase().startsWith('ar')
      ? arabicMessages[message] ?? message
      : message;
  return localized.replace(/\{(\d+)\}/g, (match, index: string) =>
    Number(index) < values.length ? String(values[Number(index)]) : match
  );
}
