import jsPDF from 'jspdf';
import autoTable from 'jspdf-autotable';
import type {
  ExamQuestion,
  ExamRecord,
  MonitoringAttempt,
  SchoolSettings,
} from '../types';
import { QUESTION_TYPE_LABELS } from '../types';

async function loadImageAsDataUrl(url: string): Promise<{ dataUrl: string; format: 'JPEG' | 'PNG' } | null> {
  try {
    const res = await fetch(url);
    if (!res.ok) return null;
    const blob = await res.blob();
    const format: 'JPEG' | 'PNG' = blob.type.includes('png') ? 'PNG' : 'JPEG';
    const dataUrl = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(new Error('Gagal membaca gambar'));
      reader.readAsDataURL(blob);
    });
    return { dataUrl, format };
  } catch {
    return null;
  }
}

async function drawKopSurat(doc: jsPDF, settings: SchoolSettings): Promise<number> {
  const pageWidth = doc.internal.pageSize.getWidth();

  if (settings.kop_image_path) {
    const kopImg = await loadImageAsDataUrl(settings.kop_image_path);
    if (kopImg) {
      doc.addImage(kopImg.dataUrl, kopImg.format, 14, 10, pageWidth - 28, 30);
      doc.setDrawColor(15, 23, 42);
      doc.setLineWidth(0.6);
      doc.line(14, 42, pageWidth - 14, 42);
      return 48;
    }
  }

  // Draw default official SMP Kristen Aletheia Jember Kop with school logo
  const logo = await loadImageAsDataUrl(settings.logo_path);
  if (logo) {
    doc.addImage(logo.dataUrl, logo.format, 15, 11, 22, 22);
  }

  const centerX = pageWidth / 2 + 6;
  doc.setTextColor(15, 23, 42);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10);
  doc.text('LEMBAGA PENDIDIKAN KRISTEN ALETHEIA', centerX, 15, { align: 'center' });

  doc.setFontSize(14);
  doc.setTextColor(30, 58, 138); // Royal Aletheia Navy
  doc.text(settings.school_name.toUpperCase(), centerX, 21.5, { align: 'center' });

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);
  doc.setTextColor(71, 85, 105);
  doc.text(settings.school_address, centerX, 26.5, { align: 'center' });
  doc.text(settings.school_phone, centerX, 31, { align: 'center' });

  // Double institutional border line
  doc.setDrawColor(30, 58, 138);
  doc.setLineWidth(0.9);
  doc.line(14, 35.5, pageWidth - 14, 35.5);
  doc.setLineWidth(0.3);
  doc.line(14, 36.8, pageWidth - 14, 36.8);

  return 43;
}

export async function downloadExamPdf(
  exam: ExamRecord,
  questions: ExamQuestion[],
  settings: SchoolSettings,
  includeAnswers: boolean
) {
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  let y = await drawKopSurat(doc, settings);

  // Document title
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(12);
  doc.setTextColor(15, 23, 42);
  doc.text(
    includeAnswers ? 'NASKAH SOAL & KUNCI JAWABAN UJIAN CBT' : 'NASKAH SOAL UJIAN CBT',
    pageWidth / 2,
    y,
    { align: 'center' }
  );
  y += 6;

  // Exam metadata box
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9.5);
  doc.setDrawColor(203, 213, 225);
  doc.setFillColor(248, 250, 252);
  doc.roundedRect(14, y, pageWidth - 28, 18, 2, 2, 'FD');

  doc.text(`Judul Ujian : ${exam.title}`, 18, y + 5.5);
  doc.text(`Mata Pelajaran : ${settings.subject_name}`, 18, y + 10.5);
  doc.text(`Tahun Ajaran : ${settings.academic_year}`, 18, y + 15.5);

  doc.text(`Kode Soal : ${exam.exam_code}`, pageWidth - 65, y + 5.5);
  doc.text(`Kelas : ${exam.class_level === 'ALL' ? 'VII / VIII / IX' : exam.class_level}`, pageWidth - 65, y + 10.5);
  doc.text(`Waktu : ${exam.duration_minutes} Menit`, pageWidth - 65, y + 15.5);
  y += 24;

  const ensureSpace = (needed: number) => {
    if (y + needed > pageHeight - 18) {
      doc.addPage();
      y = 18;
    }
  };

  for (let i = 0; i < questions.length; i++) {
    const q = questions[i];
    ensureSpace(24);

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9.5);
    doc.setTextColor(30, 58, 138);
    doc.text(
      `No. ${i + 1}  ·  ${QUESTION_TYPE_LABELS[q.type]}  (${q.points} Poin)`,
      14,
      y
    );
    y += 5;

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(10);
    doc.setTextColor(15, 23, 42);
    const promptLines = doc.splitTextToSize(q.prompt_text, pageWidth - 28) as string[];
    ensureSpace(promptLines.length * 4.8 + 4);
    doc.text(promptLines, 14, y);
    y += promptLines.length * 4.8 + 2;

    if (q.prompt_image) {
      const img = await loadImageAsDataUrl(q.prompt_image);
      if (img) {
        ensureSpace(38);
        doc.addImage(img.dataUrl, img.format, 16, y, 52, 34);
        y += 37;
      }
    }

    if (q.type === 'pilihan_ganda' && q.options.choices) {
      for (const ch of q.options.choices) {
        ensureSpace(7);
        const isRight = includeAnswers && q.answer_key?.correctChoiceId === ch.id;
        doc.setFont('helvetica', isRight ? 'bold' : 'normal');
        doc.setTextColor(isRight ? 5 : 51, isRight ? 150 : 65, isRight ? 105 : 85);
        const line = `${ch.id.toUpperCase()}. ${ch.text}${isRight ? '  [KUNCI]' : ''}`;
        const wrapped = doc.splitTextToSize(line, pageWidth - 34) as string[];
        doc.text(wrapped, 18, y);
        y += wrapped.length * 4.5 + 1;
      }
    } else if (q.type === 'benar_salah') {
      ensureSpace(7);
      doc.setFont('helvetica', 'normal');
      doc.setTextColor(51, 65, 85);
      doc.text('[  ] Benar      [  ] Salah', 18, y);
      y += 5;
      if (includeAnswers) {
        doc.setFont('helvetica', 'bold');
        doc.setTextColor(5, 150, 105);
        doc.text(
          `Kunci Jawaban: ${q.answer_key?.correctBoolean ? 'Benar' : 'Salah'}`,
          18,
          y
        );
        y += 5;
      }
    } else if (q.type === 'menjodohkan') {
      const left = q.options.leftItems || [];
      const right = q.options.rightItems || [];
      const maxLen = Math.max(left.length, right.length);
      for (let idx = 0; idx < maxLen; idx++) {
        ensureSpace(6);
        doc.setFont('helvetica', 'normal');
        doc.setTextColor(51, 65, 85);
        const lTxt = left[idx] ? `${idx + 1}. ${left[idx].text}` : '';
        const rTxt = right[idx] ? `${String.fromCharCode(65 + idx)}. ${right[idx].text}` : '';
        doc.text(lTxt.slice(0, 48), 18, y);
        doc.text(rTxt.slice(0, 48), pageWidth / 2 + 4, y);
        y += 5;
      }
      if (includeAnswers && q.answer_key?.pairs) {
        ensureSpace(7);
        doc.setFont('helvetica', 'bold');
        doc.setTextColor(5, 150, 105);
        const pairSummary = left
          .map((l, idx) => {
            const rId = q.answer_key?.pairs?.[l.id];
            const rIdx = right.findIndex((r) => r.id === rId);
            return `${idx + 1}->${rIdx >= 0 ? String.fromCharCode(65 + rIdx) : '-'}`;
          })
          .join(', ');
        doc.text(`Kunci Pasangan: ${pairSummary}`, 18, y);
        y += 5;
      }
    } else if (q.type === 'mengurutkan' && q.options.orderItems) {
      for (let idx = 0; idx < q.options.orderItems.length; idx++) {
        ensureSpace(6);
        doc.setFont('helvetica', 'normal');
        doc.setTextColor(51, 65, 85);
        const txt = `[  ] ${q.options.orderItems[idx].text}`;
        const wrapped = doc.splitTextToSize(txt, pageWidth - 34) as string[];
        doc.text(wrapped, 18, y);
        y += wrapped.length * 4.5 + 1;
      }
      if (includeAnswers && q.answer_key?.correctOrder) {
        ensureSpace(7);
        doc.setFont('helvetica', 'bold');
        doc.setTextColor(5, 150, 105);
        const orderedNames = q.answer_key.correctOrder
          .map((id) => q.options.orderItems?.find((o) => o.id === id)?.text || id)
          .join('  ->  ');
        const wrapped = doc.splitTextToSize(`Urutan Benar: ${orderedNames}`, pageWidth - 34) as string[];
        doc.text(wrapped, 18, y);
        y += wrapped.length * 4.5 + 1;
      }
    } else if (q.type === 'esai' || q.type === 'uraian') {
      if (!includeAnswers) {
        ensureSpace(q.type === 'uraian' ? 18 : 10);
        doc.setDrawColor(203, 213, 225);
        const linesCount = q.type === 'uraian' ? 3 : 1;
        for (let l = 0; l < linesCount; l++) {
          doc.line(18, y + 4 + l * 6, pageWidth - 18, y + 4 + l * 6);
        }
        y += linesCount * 6 + 3;
      } else {
        ensureSpace(12);
        doc.setFont('helvetica', 'bold');
        doc.setTextColor(5, 150, 105);
        const ansTxt = `Kunci / Contoh Jawaban: ${q.answer_key?.sampleAnswer || q.answer_key?.rubric || '-'}`;
        const wrapped = doc.splitTextToSize(ansTxt, pageWidth - 34) as string[];
        doc.text(wrapped, 18, y);
        y += wrapped.length * 4.5 + 2;
      }
    }

    if (includeAnswers && q.explanation) {
      ensureSpace(8);
      doc.setFont('helvetica', 'italic');
      doc.setFontSize(8.8);
      doc.setTextColor(71, 85, 105);
      const expLines = doc.splitTextToSize(`Pembahasan: ${q.explanation}`, pageWidth - 34) as string[];
      doc.text(expLines, 18, y);
      y += expLines.length * 4.2 + 2;
    }

    y += 3;
    doc.setDrawColor(226, 232, 240);
    doc.line(14, y, pageWidth - 14, y);
    y += 5;
  }

  const suffix = includeAnswers ? 'KUNCI_JAWABAN' : 'NASKAH_SOAL';
  doc.save(`${exam.exam_code}_${suffix}.pdf`);
}

export async function downloadResultsPdf(
  results: MonitoringAttempt[],
  filterTitle: string,
  settings: SchoolSettings
) {
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const pageWidth = doc.internal.pageSize.getWidth();
  let y = await drawKopSurat(doc, settings);

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(12);
  doc.setTextColor(15, 23, 42);
  doc.text('LAPORAN HASIL UJIAN CBT MATA PELAJARAN INFORMATIKA', pageWidth / 2, y, {
    align: 'center',
  });
  y += 5.5;

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9.5);
  doc.setTextColor(71, 85, 105);
  doc.text(
    `Cakupan: ${filterTitle}  ·  Tahun Ajaran ${settings.academic_year}  ·  Dicetak: ${new Date().toLocaleDateString('id-ID')}`,
    pageWidth / 2,
    y,
    { align: 'center' }
  );
  y += 7;

  const submitted = results.filter((r) => r.status === 'submitted');
  const scores = submitted.map((r) =>
    r.max_score > 0 ? Math.round((r.total_score / r.max_score) * 1000) / 10 : 0
  );
  const avg = scores.length ? (scores.reduce((a, b) => a + b, 0) / scores.length).toFixed(1) : '0.0';
  const maxVal = scores.length ? Math.max(...scores).toFixed(1) : '0.0';
  const minVal = scores.length ? Math.min(...scores).toFixed(1) : '0.0';

  doc.setDrawColor(203, 213, 225);
  doc.setFillColor(248, 250, 252);
  doc.roundedRect(14, y, pageWidth - 28, 12, 2, 2, 'FD');
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9);
  doc.setTextColor(15, 23, 42);
  doc.text(
    `Total Peserta: ${results.length}   |   Selesai: ${submitted.length}   |   Rata-rata Nilai (0-100): ${avg}   |   Tertinggi: ${maxVal}   |   Terendah: ${minVal}`,
    pageWidth / 2,
    y + 7.5,
    { align: 'center' }
  );
  y += 17;

  autoTable(doc, {
    startY: y,
    head: [['No', 'NIPD', 'Nama Murid', 'Kelas', 'Kode Soal', 'Benar', 'Skor', 'Nilai (0-100)', 'Durasi', 'Pelanggaran', 'Status']],
    body: results.map((r, idx) => {
      const pct = r.max_score > 0 ? ((r.total_score / r.max_score) * 100).toFixed(1) : '0.0';
      const mins = Math.floor(r.duration_seconds / 60);
      const secs = r.duration_seconds % 60;
      const statusText =
        r.status === 'submitted' ? 'Selesai' : r.status === 'unlocked' ? 'Diizinkan Ulang' : 'Mengerjakan';
      return [
        idx + 1,
        r.nipd,
        r.student_name,
        r.class_level,
        r.exam_code,
        `${r.correct_count}/${r.total_questions}`,
        `${r.total_score}/${r.max_score}`,
        pct,
        r.duration_seconds > 0 ? `${mins}m ${secs}d` : '-',
        r.cheat_count,
        statusText,
      ];
    }),
    styles: { fontSize: 8, cellPadding: 2.2 },
    headStyles: { fillColor: [30, 58, 138], textColor: 255, fontStyle: 'bold' },
    alternateRowStyles: { fillColor: [248, 250, 252] },
    margin: { left: 14, right: 14 },
  });

  const finalY = ((doc as any).lastAutoTable?.finalY ?? y + 30) + 14;
  const pageHeight = doc.internal.pageSize.getHeight();
  const sigY = finalY > pageHeight - 36 ? 25 : finalY;
  if (finalY > pageHeight - 36) doc.addPage();

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9.5);
  doc.setTextColor(15, 23, 42);
  doc.text(`Jember, ${new Date().toLocaleDateString('id-ID', { day: 'numeric', month: 'long', year: 'numeric' })}`, pageWidth - 65, sigY);
  doc.text('Guru Mata Pelajaran Informatika,', pageWidth - 65, sigY + 5);
  doc.setFont('helvetica', 'bold');
  doc.text('( ........................................... )', pageWidth - 65, sigY + 23);

  doc.save(`Laporan_Hasil_Informatika_${filterTitle.replace(/\s+/g, '_')}.pdf`);
}
