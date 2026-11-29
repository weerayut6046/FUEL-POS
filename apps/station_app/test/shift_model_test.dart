// โมเดลกะ: รวมข้อมูลจากเซิร์ฟเวอร์ + รายการที่บันทึกในเครื่องแต่ยังไม่ได้ส่ง (ออฟไลน์)
import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:station_app/core/local_db.dart';
import 'package:station_app/features/shifts/shift_model.dart';

import 'fixtures.dart';

OutboxOp op(int seq, String kind, String path, Map<String, dynamic> body) => OutboxOp(
      seq: seq,
      opId: 'op$seq',
      kind: kind,
      method: 'POST',
      path: path,
      body: jsonEncode(body),
      bytes: null,
      contentType: null,
      scope: 'shift:s1',
      label: kind,
      status: 'pending',
      attempts: 0,
      lastError: null,
      createdAt: DateTime(2026, 11, 26),
    );

void main() {
  test('เปิดกะตอนออฟไลน์: สร้างจากตั้งค่าสาขาในเครื่อง เติมปลายกะก่อนหน้าให้', () {
    final model = ShiftModel.build(
      shiftId: 's1',
      detail: null,
      setup: setupFixture,
      ops: [
        op(1, 'openShift', '/branches/b1/shifts', {'id': 's1', 'businessDate': '2026-11-26', 'shiftNo': 1, 'attendantId': 'u1', 'branchId': 'b1'}),
        op(2, 'reading', '/shifts/s1/readings', {'id': 'r1', 'nozzleId': 'n1', 'kind': 'open', 'reading': '1000.000'}),
        op(3, 'reading', '/shifts/s1/readings', {'id': 'r2', 'nozzleId': 'n1', 'kind': 'close', 'reading': '1100.000'}),
        op(4, 'collection', '/shifts/s1/collections', {'id': 'c1', 'attendantId': 'u1', 'method': 'cash', 'amountSatang': 324400}),
      ],
    )!;
    expect(model.pendingOpen, isTrue);
    expect(model.nozzles.length, 2);
    final n1 = model.nozzles.first;
    expect(n1.prevCloseMilli, 1000000);
    expect(n1.open!.pending, isTrue);
    expect(model.calc.line('n1')!.soldMilli, 100000);
    expect(model.calc.attendant('u1')!.expectedSatang, 324400);
    expect(model.calc.attendant('u1')!.diffSatang, 0);
    // หัวที่ 2 ยังไม่จด → ส่งปิดกะไม่ได้
    expect(model.calc.hasErrors, isTrue);
  });

  test('ข้อมูลจากเซิร์ฟเวอร์ + แก้ไขที่ยังไม่ได้ส่ง: แสดงค่าล่าสุดในเครื่อง', () {
    final model = ShiftModel.build(
      shiftId: 's1',
      detail: detailFixture,
      setup: setupFixture,
      ops: [
        op(1, 'reading', '/shifts/s1/readings', {'id': 'r9', 'nozzleId': 'n2', 'kind': 'close', 'reading': '2050.000', 'supersedesId': 'srv2'}),
        op(2, 'submit', '/shifts/s1/submit', {}),
      ],
    )!;
    final n2 = model.nozzles.firstWhere((n) => n.nozzleId == 'n2');
    expect(n2.close!.milli, 2050000);
    expect(n2.close!.pending, isTrue);
    expect(model.pendingSubmit, isTrue);
    expect(model.isOpen, isFalse);
  });

  test('ใบสั่งน้ำมัน: รวมจากเซิร์ฟเวอร์ + ที่รอส่ง แก้/ยกเลิกต่อสาย และเทียบกับช่องเงินเชื่อ', () {
    final setup = {
      ...setupFixture,
      'creditCustomers': [
        {'id': 'k1', 'code': 'C01', 'name': 'หจก.ขนส่งดี', 'onHold': false, 'creditLimitSatang': 5000000, 'availableSatang': 4000000, 'vehicles': [
          {'id': 'v1', 'plate': '70-1234', 'province': 'ชลบุรี'},
        ]},
      ],
    };
    Map<String, dynamic> srv(String id, String root, int amount, {String? supersedes, bool voided = false}) => {
          'id': id, 'rootId': root, 'shiftId': 's1', 'customerId': 'k1', 'customerName': 'หจก.ขนส่งดี', 'vehicleId': 'v1',
          'plate': '70-1234', 'attendantId': 'u1', 'fuelTypeId': 'f1', 'litres': '10.000', 'priceSatang': 3244,
          'amountSatang': amount, 'slipNo': null, 'odometer': null, 'photoId': null, 'overLimit': false, 'voided': voided,
          'supersedesId': supersedes, 'reason': null, 'recordedByName': 'สมชาย', 'current': true, 'invoiced': false,
        };
    final detail = {
      ...detailFixture,
      'creditSales': [srv('cs1', 'cs1', 32440), srv('cs2', 'cs2', 50000)],
      'collections': [
        {'id': 'col1', 'attendantId': 'u1', 'method': 'credit', 'amountSatang': 82440},
      ],
    };
    final base = ShiftModel.build(shiftId: 's1', detail: detail, setup: setup, ops: const [])!;
    expect(base.creditCustomers.single.vehicles.single.plate, '70-1234');
    expect(base.creditSlipTotals, {'u1': 82440});
    expect(base.issues.where((i) => i.code == 'CREDIT_SLIPS_MISMATCH'), isEmpty);

    final model = ShiftModel.build(
      shiftId: 's1',
      detail: detail,
      setup: setup,
      ops: [
        // ใบใหม่ที่ยังไม่ได้ส่ง: 20 ลิตร ดีเซลราคาในกะ 32.44 → 648.80
        op(1, 'creditSale', '/shifts/s1/credit-sales', {'id': 'cs3', 'customerId': 'k1', 'attendantId': 'u1', 'fuelTypeId': 'f1', 'litres': '20.000', 'voided': false}),
        // ยกเลิกใบ cs2 (ต่อสาย)
        op(2, 'creditSale', '/shifts/s1/credit-sales',
            {'id': 'cs4', 'customerId': 'k1', 'attendantId': 'u1', 'fuelTypeId': 'f1', 'voided': true, 'supersedesId': 'cs2', 'reason': 'ลูกค้ายกเลิก'}),
        // กรอกเป็นบาท: 500 บาท → ลิตรคิดจากราคาในกะ
        op(3, 'creditSale', '/shifts/s1/credit-sales', {'id': 'cs5', 'customerId': 'k1', 'attendantId': 'u1', 'fuelTypeId': 'f2', 'amountSatang': 50000}),
      ],
    )!;
    expect(model.creditSlips.length, 4); // cs1, cs3, cs4(ยกเลิก), cs5
    final cs3 = model.creditSlips.firstWhere((c) => c.id == 'cs3');
    expect(cs3.pending, isTrue);
    expect(cs3.amountSatang, 64880);
    expect(cs3.customerName, 'หจก.ขนส่งดี');
    final cs4 = model.creditSlips.firstWhere((c) => c.id == 'cs4');
    expect(cs4.voided, isTrue);
    expect(cs4.rootId, 'cs2');
    expect(model.creditSlips.firstWhere((c) => c.id == 'cs5').milli, 13210); // 500 / 37.85 = 13.210 ลิตร
    expect(model.creditSlipTotals, {'u1': 32440 + 64880 + 50000});
    // ช่องเงินเชื่อยังเป็นยอดเดิม → เตือน
    expect(model.issues.where((i) => i.code == 'CREDIT_SLIPS_MISMATCH').length, 1);
  });

  test('ไม่มีข้อมูลบนเซิร์ฟเวอร์และไม่มีรายการเปิดกะในเครื่อง → ไม่พบ', () {
    expect(ShiftModel.build(shiftId: 'x', detail: null, setup: setupFixture, ops: const []), isNull);
  });
}
