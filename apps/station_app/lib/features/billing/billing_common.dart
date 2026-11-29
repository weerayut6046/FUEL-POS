/// ส่วนที่ใช้ร่วมกันของหน้าลูกค้า·บิล (ต้องออนไลน์ — เลขที่เอกสารออกจากระบบเท่านั้น)
library;

import 'package:flutter/foundation.dart' show kIsWeb;
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';
import 'package:url_launcher/url_launcher.dart';

import '../../core/session.dart';
import '../../core/units.dart';
import '../../widgets/common.dart';
import '../data.dart' show Json;

export '../data.dart' show Json;

/// path + query → "/tax-invoices?branchId=..." (ตัดค่าว่างออก)
String qpath(String path, Map<String, String?> query) {
  final q = {for (final e in query.entries) if (e.value != null && e.value!.isNotEmpty) e.key: e.value!};
  return q.isEmpty ? path : Uri(path: path, queryParameters: q).toString();
}

const docKindLabel = {
  'credit_invoice': 'ใบแจ้งหนี้',
  'tax_invoice': 'ใบกำกับภาษีเต็มรูป',
  'abb': 'ใบกำกับภาษีอย่างย่อ',
};

const payMethodLabel = {
  'cash': 'เงินสด',
  'transfer': 'โอนเงิน',
  'cheque': 'เช็ค',
  'card': 'บัตร',
  'other': 'อื่นๆ',
};

/// แยก VAT จากราคารวม VAT — สูตรเดียวกับเซิร์ฟเวอร์ (billing/money-text.ts)
({int subtotal, int vat}) splitVat(int totalSatang, int rateBp, {bool registered = true}) {
  if (!registered || rateBp <= 0) return (subtotal: totalSatang, vat: 0);
  final vat = divRoundHalfUp(totalSatang * rateBp, 10000 + rateBp);
  return (subtotal: totalSatang - vat, vat: vat);
}

/// "2569-11" ← "2026-11" (เดือน/ปี พ.ศ.)
const thaiMonths = ['มกราคม', 'กุมภาพันธ์', 'มีนาคม', 'เมษายน', 'พฤษภาคม', 'มิถุนายน', 'กรกฎาคม', 'สิงหาคม', 'กันยายน', 'ตุลาคม', 'พฤศจิกายน', 'ธันวาคม'];

String monthLabelTh(String month) {
  final y = int.parse(month.substring(0, 4));
  final m = int.parse(month.substring(5, 7));
  return '${thaiMonths[m - 1]} ${y + 543}';
}

String shiftMonth(String month, int delta) {
  final y = int.parse(month.substring(0, 4));
  final m = int.parse(month.substring(5, 7)) - 1 + delta;
  final d = DateTime(y, m + 1, 1);
  return '${d.year.toString().padLeft(4, '0')}-${d.month.toString().padLeft(2, '0')}';
}

({String from, String to}) monthRange(String month) {
  final y = int.parse(month.substring(0, 4));
  final m = int.parse(month.substring(5, 7));
  final last = DateTime(y, m + 1, 0).day;
  return (from: '$month-01', to: '$month-${last.toString().padLeft(2, '0')}');
}

/// ขอลิงก์พิมพ์ (ใช้ได้ 15 นาที) แล้วเปิดในแท็บใหม่ — พิมพ์หรือบันทึกเป็น PDF จากเบราว์เซอร์
Future<void> openPrint(BuildContext context, WidgetRef ref, String linkPath, [Json? body]) async {
  final api = ref.read(apiProvider);
  Uri? url;
  final ok = await runApi(context, () async {
    final res = await api.post<Json>(linkPath, body ?? const {});
    url = Uri.parse(api.baseUrl).resolve(res['path'] as String);
  });
  if (!ok || url == null || !context.mounted) return;
  final launched = await _launch(url!);
  if (launched || !context.mounted) return;
  // เบราว์เซอร์บล็อกหน้าต่างใหม่ → ให้กดเปิดเอง
  await showDialog<void>(
    context: context,
    builder: (c) => AlertDialog(
      title: const Text('เอกสารพร้อมพิมพ์'),
      content: const Text('กดปุ่มด้านล่างเพื่อเปิดหน้าพิมพ์ (ลิงก์ใช้ได้ 15 นาที)'),
      actions: [
        TextButton(onPressed: () => Navigator.pop(c), child: const Text('ปิด')),
        FilledButton.icon(
          onPressed: () {
            _launch(url!);
            Navigator.pop(c);
          },
          icon: const Icon(Icons.open_in_new),
          label: const Text('เปิดหน้าพิมพ์'),
        ),
      ],
    ),
  );
}

/// เว็บ: แท็บใหม่ · มือถือ: เปิดใน Chrome/เบราว์เซอร์หลัก (สั่งพิมพ์หรือบันทึก PDF ได้)
Future<bool> _launch(Uri url) => launchUrl(
      url,
      mode: kIsWeb ? LaunchMode.platformDefault : LaunchMode.externalApplication,
      webOnlyWindowName: '_blank',
    );

/// ตัวเลขสรุปเล็กๆ บนการ์ด
class Stat extends StatelessWidget {
  const Stat({super.key, required this.label, required this.value, this.color, this.sub});
  final String label;
  final String value;
  final Color? color;
  final String? sub;

  @override
  Widget build(BuildContext context) {
    final t = Theme.of(context).textTheme;
    return Card(
      child: Padding(
        padding: const EdgeInsets.all(14),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(label, style: t.bodySmall),
            const SizedBox(height: 4),
            Text(value, style: t.titleLarge?.copyWith(fontWeight: FontWeight.w700, color: color)),
            if (sub != null) Text(sub!, style: t.bodySmall),
          ],
        ),
      ),
    );
  }
}

/// แถวการ์ดสถิติที่ตัดบรรทัดตามความกว้าง
class StatRow extends StatelessWidget {
  const StatRow({super.key, required this.children});
  final List<Widget> children;

  @override
  Widget build(BuildContext context) => LayoutBuilder(builder: (context, c) {
        final cols = c.maxWidth > 760 ? children.length : (c.maxWidth > 420 ? 2 : 1);
        final w = (c.maxWidth - (cols - 1) * 12) / cols;
        return Wrap(spacing: 12, runSpacing: 12, children: [for (final w0 in children) SizedBox(width: w, child: w0)]);
      });
}

class DocStatusChip extends StatelessWidget {
  const DocStatusChip({super.key, required this.status, this.overdue = false, this.outstanding});
  final String status;
  final bool overdue;
  final int? outstanding;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    final (label, color) = status == 'cancelled'
        ? ('ยกเลิก', scheme.outline)
        : overdue
            ? ('เกินกำหนด', scheme.error)
            : outstanding != null && outstanding! > 0
                ? ('ค้างชำระ', Colors.orange.shade800)
                : outstanding == 0
                    ? ('ชำระแล้ว', Colors.green.shade700)
                    : ('ออกแล้ว', scheme.primary);
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 2),
      decoration: BoxDecoration(border: Border.all(color: color), borderRadius: BorderRadius.circular(12)),
      child: Text(label, style: TextStyle(color: color, fontSize: 12)),
    );
  }
}
