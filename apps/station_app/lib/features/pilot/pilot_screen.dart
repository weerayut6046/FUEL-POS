/// ผลการใช้ระบบของปั๊มนำร่อง — เทียบตัวเลขก่อนใช้ (สมุด) กับหลังใช้ (ระบบ) และนับด่าน 2 (ปิดกะด้วยระบบ 30 วันติด)
library;

import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import '../../core/format.dart';
import '../../core/responsive.dart';
import '../../core/session.dart';
import '../../core/units.dart';
import '../../widgets/common.dart';
import '../data.dart';

typedef Json = Map<String, dynamic>;

class PilotScreen extends ConsumerStatefulWidget {
  const PilotScreen({super.key});

  @override
  ConsumerState<PilotScreen> createState() => _PilotScreenState();
}

class _PilotScreenState extends ConsumerState<PilotScreen> {
  int _days = 30;

  @override
  Widget build(BuildContext context) {
    final session = ref.watch(sessionProvider)!;
    final branchId = session.branchId;
    if (branchId == null) return const Center(child: Text('เลือกสาขาก่อน'));
    final to = todayIso();
    final from = addDays(to, -(_days - 1));
    final path = '/branches/$branchId/pilot-report?from=$from&to=$to';
    final report = ref.watch(settingsGetProvider(path));

    return AsyncBody(
      value: report,
      onRetry: () => ref.invalidate(settingsGetProvider(path)),
      builder: (data) {
        final r = data as Json;
        final wide = context.isExpanded;
        final left = [
          _Gate2Card(gate: r['gate2'] as Json),
          const SizedBox(height: 16),
          _ComparisonCard(rows: (r['comparisons'] as List).cast<Json>(), hasBaseline: r['baseline'] != null),
        ];
        final right = [
          _SystemCard(system: r['system'] as Json),
          const SizedBox(height: 16),
          _BaselineCard(branchId: branchId, baseline: r['baseline'] as Json?, onSaved: () => ref.invalidate(settingsGetProvider(path))),
        ];
        return ListView(
          padding: const EdgeInsets.all(16),
          children: [
            Wrap(
              spacing: 12,
              runSpacing: 8,
              crossAxisAlignment: WrapCrossAlignment.center,
              children: [
                Text('ผลการใช้ระบบ', style: Theme.of(context).textTheme.headlineSmall),
                SegmentedButton<int>(
                  showSelectedIcon: false,
                  segments: const [
                    ButtonSegment(value: 30, label: Text('30 วัน')),
                    ButtonSegment(value: 60, label: Text('60 วัน')),
                    ButtonSegment(value: 90, label: Text('90 วัน')),
                  ],
                  selected: {_days},
                  onSelectionChanged: (v) => setState(() => _days = v.first),
                ),
                OutlinedButton.icon(
                  onPressed: () async {
                    await Clipboard.setData(ClipboardData(text: r['summaryText'] as String));
                    if (context.mounted) showMessage(context, 'คัดลอกสรุปแล้ว — วางใน LINE หรือเอกสารกรณีศึกษาได้เลย');
                  },
                  icon: const Icon(Icons.copy),
                  label: const Text('คัดลอกสรุป'),
                ),
              ],
            ),
            const SizedBox(height: 4),
            Text('${thaiDate(r['range']['from'] as String)} – ${thaiDate(r['range']['to'] as String)} · ${r['system']['shiftCount']} กะที่ปิดแล้ว',
                style: Theme.of(context).textTheme.bodySmall),
            const SizedBox(height: 16),
            if (wide)
              Row(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Expanded(flex: 3, child: Column(children: left)),
                  const SizedBox(width: 16),
                  Expanded(flex: 2, child: Column(children: right)),
                ],
              )
            else ...[...left, const SizedBox(height: 16), ...right],
          ],
        );
      },
    );
  }
}

class _Card extends StatelessWidget {
  const _Card({required this.title, required this.child, this.subtitle});
  final String title;
  final String? subtitle;
  final Widget child;

  @override
  Widget build(BuildContext context) => Card(
        child: Padding(
          padding: const EdgeInsets.all(16),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Text(title, style: Theme.of(context).textTheme.titleMedium?.copyWith(fontWeight: FontWeight.w600)),
              if (subtitle != null) Text(subtitle!, style: Theme.of(context).textTheme.bodySmall),
              const SizedBox(height: 12),
              child,
            ],
          ),
        ),
      );
}

/// ด่าน 2: ปิดกะด้วยระบบ 30 วันติด ไม่กลับไปใช้สมุด
class _Gate2Card extends StatelessWidget {
  const _Gate2Card({required this.gate});
  final Json gate;

  @override
  Widget build(BuildContext context) {
    final days = gate['streakDays'] as int;
    final target = gate['targetDays'] as int;
    final passed = gate['passed'] == true;
    final scheme = Theme.of(context).colorScheme;
    return _Card(
      title: 'ด่าน 2 · ปิดกะด้วยระบบต่อเนื่อง',
      subtitle: 'เป้าหมายในแผน: ปั๊มนำร่องปิดกะด้วยระบบ $target วันติด ไม่กลับไปใช้สมุด',
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            crossAxisAlignment: CrossAxisAlignment.end,
            children: [
              Text('$days', style: Theme.of(context).textTheme.displaySmall?.copyWith(fontWeight: FontWeight.w700)),
              Padding(padding: const EdgeInsets.only(left: 6, bottom: 8), child: Text('/ $target วัน')),
              const Spacer(),
              if (passed)
                Chip(
                  avatar: Icon(Icons.verified, color: Colors.green.shade700),
                  label: const Text('ผ่านด่าน 2'),
                  visualDensity: VisualDensity.compact,
                ),
            ],
          ),
          const SizedBox(height: 8),
          ClipRRect(
            borderRadius: BorderRadius.circular(4),
            child: LinearProgressIndicator(
              value: (days / target).clamp(0, 1).toDouble(),
              minHeight: 10,
              color: passed ? Colors.green.shade700 : scheme.primary,
              backgroundColor: scheme.surfaceContainerHighest,
            ),
          ),
          if (gate['brokenAt'] != null) ...[
            const SizedBox(height: 8),
            Text('นับต่อเนื่องจากหลังวันที่ ${thaiDate(gate['brokenAt'] as String)} (${gate['reason']})', style: Theme.of(context).textTheme.bodySmall),
          ],
        ],
      ),
    );
  }
}

class _ComparisonCard extends StatelessWidget {
  const _ComparisonCard({required this.rows, required this.hasBaseline});
  final List<Json> rows;
  final bool hasBaseline;

  String _fmt(Json r, num? v) {
    if (v == null) return '-';
    return switch (r['unit']) {
      'บาท' => fmtBaht((v * 100).round()),
      'ลิตร' => fmtLitres((v * 1000).round()),
      _ => '$v',
    };
  }

  Widget _change(BuildContext context, Json r) {
    final scheme = Theme.of(context).colorScheme;
    final pctText = r['changePercent'] == null ? '' : ' ${(r['changePercent'] as num).abs()}%';
    return switch (r['better']) {
      true => Row(mainAxisSize: MainAxisSize.min, children: [
          Icon(Icons.trending_up, size: 18, color: Colors.green.shade700),
          const SizedBox(width: 4),
          Text('ดีขึ้น$pctText'),
        ]),
      false => Row(mainAxisSize: MainAxisSize.min, children: [
          Icon(Icons.trending_down, size: 18, color: scheme.error),
          const SizedBox(width: 4),
          Text('แย่ลง$pctText'),
        ]),
      _ => const Text('-'),
    };
  }

  @override
  Widget build(BuildContext context) {
    final subtitle = hasBaseline ? 'ก่อน = ตัวเลขจากสมุด · หลัง = คำนวณจากระบบ' : 'ยังไม่ได้กรอกตัวเลขตั้งต้นจากสมุด — กรอกที่การ์ด "ตัวเลขก่อนใช้ระบบ"';
    if (context.isCompact) {
      // มือถือ: ทีละตัวชี้วัด อ่านได้โดยไม่ต้องเลื่อนแนวนอน
      return _Card(
        title: 'ก่อน / หลังใช้ระบบ',
        subtitle: subtitle,
        child: Column(
          children: [
            for (final r in rows)
              ListTile(
                contentPadding: EdgeInsets.zero,
                title: Text('${r['label']} (${r['unit']})'),
                subtitle: Text('ก่อน ${_fmt(r, r['before'] as num?)}  →  หลัง ${_fmt(r, r['after'] as num?)}'),
                trailing: _change(context, r),
              ),
          ],
        ),
      );
    }
    return _Card(
      title: 'ก่อน / หลังใช้ระบบ',
      subtitle: subtitle,
      child: SingleChildScrollView(
        scrollDirection: Axis.horizontal,
        child: DataTable(
          columnSpacing: 20,
          columns: const [
            DataColumn(label: Text('ตัวชี้วัด')),
            DataColumn(label: Text('ก่อน'), numeric: true),
            DataColumn(label: Text('หลัง'), numeric: true),
            DataColumn(label: Text('เปลี่ยน')),
          ],
          rows: [
            for (final r in rows)
              DataRow(cells: [
                DataCell(Text('${r['label']} (${r['unit']})')),
                DataCell(Text(_fmt(r, r['before'] as num?))),
                DataCell(Text(_fmt(r, r['after'] as num?), style: const TextStyle(fontWeight: FontWeight.w600))),
                DataCell(_change(context, r)),
              ]),
          ],
        ),
      ),
    );
  }
}

class _SystemCard extends StatelessWidget {
  const _SystemCard({required this.system});
  final Json system;

  @override
  Widget build(BuildContext context) {
    final cash = system['cash'] as Json;
    final fuel = system['fuel'] as Json;
    final closing = system['closing'] as Json;
    final approval = system['approval'] as Json;
    final quality = system['quality'] as Json;
    Widget row(String a, String b) => Padding(
          padding: const EdgeInsets.symmetric(vertical: 3),
          child: Row(children: [Expanded(child: Text(a)), Text(b, style: const TextStyle(fontWeight: FontWeight.w600))]),
        );
    return _Card(
      title: 'ตัวเลขจากระบบ',
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          row('เงินขาดรวม', '${fmtBaht(cash['shortSatang'] as int)} บาท'),
          row('เงินเกินรวม', '${fmtBaht(cash['overSatang'] as int)} บาท'),
          row('กะที่เงินตรงพอดี', '${cash['exactPercent'] ?? '-'}%'),
          const Divider(),
          row('ลิตรที่ขาย (ถังที่วัดครบ)', '${fmtLitresApi(fuel['soldLitres'] as String)} ลิตร'),
          row('น้ำมันขาด/เกินสุทธิ', '${fmtLitresApi(fuel['netVarianceLitres'] as String)} ลิตร (${fuel['variancePercent'] ?? '-'}%)'),
          for (final t in (fuel['perTank'] as List).cast<Json>())
            row('  · ${t['name']} (${t['days']} วัน)', '${fmtLitresApi(t['varianceLitres'] as String)} ลิตร'),
          const Divider(),
          row('เวลาปิดกะ (มัธยฐาน)', closing['medianMinutes'] == null ? '-' : '${closing['medianMinutes']} นาที'),
          row('ส่งปิดกะ → ผู้จัดการยืนยัน', approval['medianHours'] == null ? '-' : '${approval['medianHours']} ชั่วโมง'),
          row('กะรอยืนยัน', '${system['pendingApproval']}'),
          const Divider(),
          row('แก้ตัวเลข', '${quality['corrections']} ครั้ง (${quality['correctionsPerShift']}/กะ)'),
          row('มีรูปมิเตอร์', '${quality['photoCoveragePercent'] ?? '-'}%'),
        ],
      ),
    );
  }
}

/// ตัวเลขตั้งต้นจากสมุด/Excel 1 เดือนก่อนใช้ระบบ (ตามแผน 30 วันแรก)
class _BaselineCard extends StatelessWidget {
  const _BaselineCard({required this.branchId, required this.baseline, required this.onSaved});
  final String branchId;
  final Json? baseline;
  final VoidCallback onSaved;

  @override
  Widget build(BuildContext context) {
    final b = baseline;
    return _Card(
      title: 'ตัวเลขก่อนใช้ระบบ',
      subtitle: 'จากสมุดหรือ Excel ประมาณ 1 เดือน — ใช้เทียบเป็นกรณีศึกษา',
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          if (b == null)
            const Text('ยังไม่ได้กรอก')
          else
            Text([
              '${thaiDate(b['periodFrom'] as String)} – ${thaiDate(b['periodTo'] as String)} · ${b['shiftCount']} กะ',
              if (b['source'] != null) 'ที่มา: ${b['source']}',
              'เงินขาด ${fmtBaht(b['cashShortSatang'] as int)} · เกิน ${fmtBaht(b['cashOverSatang'] as int)} บาท',
              if (b['fuelVarianceLitres'] != null) 'น้ำมันขาด/เกิน ${fmtLitresApi(b['fuelVarianceLitres'] as String)} ลิตร',
              if (b['closeMinutes'] != null) 'ปิดกะ ${b['closeMinutes']} นาที',
            ].join('\n')),
          const SizedBox(height: 12),
          OutlinedButton.icon(
            onPressed: () async {
              final saved = await showDialog<bool>(context: context, builder: (_) => _BaselineDialog(branchId: branchId, baseline: b));
              if (saved == true) onSaved();
            },
            icon: const Icon(Icons.edit_note),
            label: Text(b == null ? 'กรอกตัวเลขตั้งต้น' : 'แก้ไข'),
          ),
        ],
      ),
    );
  }
}

class _BaselineDialog extends ConsumerStatefulWidget {
  const _BaselineDialog({required this.branchId, required this.baseline});
  final String branchId;
  final Json? baseline;

  @override
  ConsumerState<_BaselineDialog> createState() => _BaselineDialogState();
}

class _BaselineDialogState extends ConsumerState<_BaselineDialog> {
  late String _from = widget.baseline?['periodFrom'] as String? ?? addDays(todayIso(), -60);
  late String _to = widget.baseline?['periodTo'] as String? ?? addDays(todayIso(), -31);
  late final _source = TextEditingController(text: widget.baseline?['source'] as String? ?? 'สมุดปิดกะ');
  late final _shifts = TextEditingController(text: '${widget.baseline?['shiftCount'] ?? ''}');
  late final _short = TextEditingController(text: _baht(widget.baseline?['cashShortSatang']));
  late final _over = TextEditingController(text: _baht(widget.baseline?['cashOverSatang']));
  late final _withDiff = TextEditingController(text: '${widget.baseline?['shiftsWithDiff'] ?? ''}');
  late final _sold = TextEditingController(text: widget.baseline?['fuelSoldLitres'] as String? ?? '');
  late final _loss = TextEditingController(text: _abs(widget.baseline?['fuelVarianceLitres'] as String?));
  /// ค่าเริ่มต้นเป็น "ขาด" ยกเว้นตัวเลขเดิมเป็นบวก (เกิน)
  late bool _lossIsShort = !((widget.baseline?['fuelVarianceLitres'] as String?)?.startsWith(RegExp(r'\d')) ?? false);
  late final _tanks = TextEditingController(text: '${widget.baseline?['tankCount'] ?? ''}');
  late final _close = TextEditingController(text: '${widget.baseline?['closeMinutes'] ?? ''}');
  late final _delay = TextEditingController(text: '${widget.baseline?['reportDelayHours'] ?? ''}');

  static String _baht(dynamic satang) => satang == null ? '' : (satang as int) == 0 ? '0' : (satang / 100).toStringAsFixed(2);
  static String _abs(String? litres) => litres == null ? '' : litres.replaceFirst('-', '');
  static int? _int(TextEditingController c) => c.text.trim().isEmpty ? null : int.tryParse(c.text.trim());
  static num? _num(TextEditingController c) => c.text.trim().isEmpty ? null : num.tryParse(c.text.trim());

  @override
  void dispose() {
    for (final c in [_source, _shifts, _short, _over, _withDiff, _sold, _loss, _tanks, _close, _delay]) {
      c.dispose();
    }
    super.dispose();
  }

  Future<void> _save() async {
    final shifts = _int(_shifts);
    final short = tryParseBaht(_short.text);
    final over = tryParseBaht(_over.text);
    if (shifts == null || shifts < 1 || short == null || over == null) {
      showMessage(context, 'กรอกจำนวนกะ และยอดเงินขาด/เกิน (ใส่ 0 ได้)', error: true);
      return;
    }
    final loss = _loss.text.trim().isEmpty ? null : tryParseLitres(_loss.text);
    final body = {
      'periodFrom': _from,
      'periodTo': _to,
      'source': _source.text.trim().isEmpty ? null : _source.text.trim(),
      'shiftCount': shifts,
      'cashShortSatang': short,
      'cashOverSatang': over,
      'shiftsWithDiff': _int(_withDiff),
      'fuelSoldLitres': _sold.text.trim().isEmpty ? null : litresToApi(tryParseLitres(_sold.text) ?? 0),
      'fuelVarianceLitres': loss == null ? null : litresToApi(_lossIsShort ? -loss : loss),
      'tankCount': _int(_tanks),
      'closeMinutes': _num(_close),
      'reportDelayHours': _num(_delay),
    };
    final ok = await runApi(context, () => ref.read(apiProvider).put<dynamic>('/branches/${widget.branchId}/pilot-baseline', body), success: 'บันทึกแล้ว');
    if (ok && mounted) Navigator.pop(context, true);
  }

  Widget _date(String label, String value, ValueChanged<String> onPick) => ListTile(
        contentPadding: EdgeInsets.zero,
        title: Text(label),
        subtitle: Text(thaiDate(value)),
        onTap: () async {
          final d = await showDatePicker(context: context, initialDate: DateTime.parse(value), firstDate: DateTime(2020), lastDate: DateTime.now());
          if (d != null) setState(() => onPick(isoDateOf(d)));
        },
      );

  @override
  Widget build(BuildContext context) {
    const gap = SizedBox(height: 12);
    return AlertDialog(
      title: const Text('ตัวเลขก่อนใช้ระบบ'),
      content: SizedBox(
        width: 460,
        child: SingleChildScrollView(
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Row(children: [
                Expanded(child: _date('ตั้งแต่', _from, (v) => _from = v)),
                Expanded(child: _date('ถึง', _to, (v) => _to = v)),
              ]),
              TextField(controller: _source, decoration: const InputDecoration(labelText: 'ที่มาของตัวเลข')),
              gap,
              DecimalField(controller: _shifts, label: 'จำนวนกะในช่วงนี้', decimals: 0),
              gap,
              Row(children: [
                Expanded(child: DecimalField(controller: _short, label: 'เงินขาดรวม', decimals: 2, suffix: 'บาท')),
                const SizedBox(width: 12),
                Expanded(child: DecimalField(controller: _over, label: 'เงินเกินรวม', decimals: 2, suffix: 'บาท')),
              ]),
              gap,
              DecimalField(controller: _withDiff, label: 'จำนวนกะที่เงินไม่ตรง (ถ้ามี)', decimals: 0),
              const Divider(height: 32),
              DecimalField(controller: _sold, label: 'ลิตรที่ขายทั้งช่วง (ถ้ามี)', suffix: 'ลิตร'),
              gap,
              Row(children: [
                Expanded(child: DecimalField(controller: _loss, label: 'น้ำมันขาด/เกินรวมทุกถัง', suffix: 'ลิตร')),
                const SizedBox(width: 8),
                SegmentedButton<bool>(
                  showSelectedIcon: false,
                  segments: const [ButtonSegment(value: true, label: Text('ขาด')), ButtonSegment(value: false, label: Text('เกิน'))],
                  selected: {_lossIsShort},
                  onSelectionChanged: (v) => setState(() => _lossIsShort = v.first),
                ),
              ]),
              gap,
              DecimalField(controller: _tanks, label: 'จำนวนถัง', decimals: 0),
              const Divider(height: 32),
              DecimalField(controller: _close, label: 'เวลาที่ใช้ปิดกะโดยเฉลี่ย', decimals: 1, suffix: 'นาที'),
              gap,
              DecimalField(controller: _delay, label: 'เจ้าของเห็นตัวเลขหลังปิดกะ', decimals: 1, suffix: 'ชั่วโมง'),
            ],
          ),
        ),
      ),
      actions: [
        TextButton(onPressed: () => Navigator.pop(context), child: const Text('ยกเลิก')),
        FilledButton(onPressed: _save, child: const Text('บันทึก')),
      ],
    );
  }
}
