import * as XLSX from 'xlsx';
import type { MonitoringAttempt } from '../types';

export function exportResultsToXlsx(results: MonitoringAttempt[], label: string) {
  const rows = results.map((r, idx) => {
    const nilai100 = r.max_score > 0 ? Math.round((r.total_score / r.max_score) * 1000) / 10 : 0;
    const mins = Math.floor(r.duration_seconds / 60);
    const secs = r.duration_seconds % 60;
    return {
      No: idx + 1,
      NIPD: r.nipd,
      'Nama Murid': r.student_name,
      Kelas: r.class_level,
      'Kode Soal': r.exam_code,
      'Judul Ujian': r.exam_title,
      'Soal Benar': r.correct_count,
      'Total Soal': r.total_questions,
      'Skor Mentah': r.total_score,
      'Skor Maksimal': r.max_score,
      'Nilai (0-100)': nilai100,
      Durasi: r.duration_seconds > 0 ? `${mins}m ${secs}d` : '-',
      Pelanggaran: r.cheat_count,
      'Percobaan Login Ulang': r.relogin_attempts,
      Status: r.status === 'submitted' ? 'Selesai' : r.status === 'unlocked' ? 'Diizinkan Ulang' : 'Aktif',
      'Waktu Submit': r.submitted_at ? new Date(r.submitted_at).toLocaleString('id-ID') : '-',
    };
  });

  const worksheet = XLSX.utils.json_to_sheet(rows);
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, worksheet, 'Hasil Ujian Informatika');
  XLSX.writeFile(workbook, `Database_Hasil_CBT_${label.replace(/\s+/g, '_')}.xlsx`);
}

export function exportResultsToCsv(results: MonitoringAttempt[], label: string) {
  const rows = results.map((r, idx) => {
    const nilai100 = r.max_score > 0 ? Math.round((r.total_score / r.max_score) * 1000) / 10 : 0;
    return {
      No: idx + 1,
      NIPD: r.nipd,
      Nama: r.student_name,
      Kelas: r.class_level,
      KodeSoal: r.exam_code,
      Benar: r.correct_count,
      TotalSoal: r.total_questions,
      Skor: r.total_score,
      SkorMaksimal: r.max_score,
      Nilai: nilai100,
      DurasiDetik: r.duration_seconds,
      Pelanggaran: r.cheat_count,
      Status: r.status,
    };
  });
  const worksheet = XLSX.utils.json_to_sheet(rows);
  const csv = XLSX.utils.sheet_to_csv(worksheet);
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `Database_Hasil_CBT_${label.replace(/\s+/g, '_')}.csv`;
  a.click();
  URL.revokeObjectURL(url);
}

export function downloadStudentTemplateXlsx() {
  const sample = [
    { NIPD: '2607010', 'Nama Lengkap': 'Contoh Murid Kelas 7', Kelas: 'VII' },
    { NIPD: '2608010', 'Nama Lengkap': 'Contoh Murid Kelas 8', Kelas: 'VIII' },
    { NIPD: '2609010', 'Nama Lengkap': 'Contoh Murid Kelas 9', Kelas: 'IX' },
  ];
  const worksheet = XLSX.utils.json_to_sheet(sample);
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, worksheet, 'Data Murid');
  XLSX.writeFile(workbook, 'Template_Upload_NIPD_Murid.xlsx');
}
