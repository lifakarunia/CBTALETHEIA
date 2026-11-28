import Database from 'better-sqlite3';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';

const DATA_DIR = path.resolve(process.cwd(), 'data');
export const UPLOADS_DIR = path.resolve(process.cwd(), 'uploads');

if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}
if (!fs.existsSync(UPLOADS_DIR)) {
  fs.mkdirSync(UPLOADS_DIR, { recursive: true });
}

const DB_PATH = path.join(DATA_DIR, 'aletheia_cbt.db');
export const db = new Database(DB_PATH);

db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split(':');
  if (parts.length !== 2) return false;
  const [salt, keyHex] = parts;
  const keyBuffer = Buffer.from(keyHex, 'hex');
  const derivedBuffer = crypto.scryptSync(password, salt, 64);
  if (keyBuffer.length !== derivedBuffer.length) return false;
  return crypto.timingSafeEqual(keyBuffer, derivedBuffer);
}

export function hashToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

export function initDatabase() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS school_settings (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      school_name TEXT NOT NULL,
      school_address TEXT NOT NULL,
      school_phone TEXT NOT NULL,
      subject_name TEXT NOT NULL,
      academic_year TEXT NOT NULL,
      headmaster_name TEXT NOT NULL,
      logo_path TEXT NOT NULL,
      kop_image_path TEXT,
      spreadsheet_webhook_url TEXT
    );

    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT UNIQUE NOT NULL,
      full_name TEXT NOT NULL,
      role TEXT NOT NULL CHECK(role IN ('admin', 'teacher')),
      subject TEXT NOT NULL DEFAULT 'Informatika',
      password_hash TEXT NOT NULL,
      active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS students (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      nipd TEXT UNIQUE NOT NULL,
      full_name TEXT NOT NULL,
      class_level TEXT NOT NULL CHECK(class_level IN ('VII', 'VIII', 'IX')),
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS exams (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      title TEXT NOT NULL,
      exam_code TEXT UNIQUE NOT NULL,
      class_level TEXT NOT NULL CHECK(class_level IN ('VII', 'VIII', 'IX', 'ALL')),
      duration_minutes INTEGER NOT NULL DEFAULT 60,
      is_active INTEGER NOT NULL DEFAULT 1,
      shuffle_questions INTEGER NOT NULL DEFAULT 0,
      created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS questions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      exam_id INTEGER NOT NULL REFERENCES exams(id) ON DELETE CASCADE,
      order_index INTEGER NOT NULL,
      type TEXT NOT NULL CHECK(type IN ('pilihan_ganda', 'benar_salah', 'menjodohkan', 'mengurutkan', 'esai', 'uraian')),
      prompt_text TEXT NOT NULL,
      prompt_image TEXT,
      options_json TEXT NOT NULL,
      answer_key_json TEXT NOT NULL,
      explanation TEXT NOT NULL DEFAULT '',
      points REAL NOT NULL DEFAULT 10
    );

    CREATE TABLE IF NOT EXISTS attempts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      exam_id INTEGER NOT NULL REFERENCES exams(id) ON DELETE CASCADE,
      student_id INTEGER NOT NULL REFERENCES students(id) ON DELETE CASCADE,
      status TEXT NOT NULL CHECK(status IN ('in_progress', 'submitted', 'unlocked')) DEFAULT 'in_progress',
      started_at TEXT NOT NULL,
      submitted_at TEXT,
      duration_seconds INTEGER NOT NULL DEFAULT 0,
      answered_count INTEGER NOT NULL DEFAULT 0,
      correct_count INTEGER NOT NULL DEFAULT 0,
      total_questions INTEGER NOT NULL DEFAULT 0,
      total_score REAL NOT NULL DEFAULT 0,
      max_score REAL NOT NULL DEFAULT 0,
      cheat_count INTEGER NOT NULL DEFAULT 0,
      relogin_attempts INTEGER NOT NULL DEFAULT 0,
      unlock_count INTEGER NOT NULL DEFAULT 0,
      current_question_index INTEGER NOT NULL DEFAULT 0,
      last_heartbeat_at TEXT,
      UNIQUE(exam_id, student_id)
    );

    CREATE TABLE IF NOT EXISTS attempt_answers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      attempt_id INTEGER NOT NULL REFERENCES attempts(id) ON DELETE CASCADE,
      question_id INTEGER NOT NULL REFERENCES questions(id) ON DELETE CASCADE,
      answer_json TEXT NOT NULL,
      is_correct INTEGER,
      points_earned REAL NOT NULL DEFAULT 0,
      ai_feedback TEXT NOT NULL DEFAULT '',
      graded_by TEXT NOT NULL DEFAULT 'pending',
      UNIQUE(attempt_id, question_id)
    );

    CREATE TABLE IF NOT EXISTS cheat_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      attempt_id INTEGER REFERENCES attempts(id) ON DELETE CASCADE,
      student_id INTEGER NOT NULL REFERENCES students(id) ON DELETE CASCADE,
      exam_id INTEGER NOT NULL REFERENCES exams(id) ON DELETE CASCADE,
      event_type TEXT NOT NULL,
      detail TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sessions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      token_hash TEXT UNIQUE NOT NULL,
      principal_type TEXT NOT NULL CHECK(principal_type IN ('admin', 'teacher', 'student')),
      principal_id INTEGER NOT NULL,
      device_id TEXT NOT NULL,
      exam_id INTEGER,
      active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      expires_at TEXT NOT NULL
    );
  `);

  const settingsCount = db.prepare('SELECT COUNT(*) as count FROM school_settings').get() as { count: number };
  if (settingsCount.count === 0) {
    db.prepare(`
      INSERT INTO school_settings (
        id, school_name, school_address, school_phone, subject_name,
        academic_year, headmaster_name, logo_path, kop_image_path, spreadsheet_webhook_url
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      1,
      'SMP Kristen Aletheia Jember',
      'Jalan Kertanegara 1 no 9, Jember',
      'Telp. (0331) 485221 · Email: info@smpkaletheiajember.sch.id',
      'Informatika',
      '2026/2027',
      'Kepala SMP Kristen Aletheia Jember',
      '/src/assets/images/school_logo_aletheia_1795880353781.jpg',
      null,
      null
    );
  } else {
    db.prepare(
      "UPDATE school_settings SET school_address = ? WHERE id = 1 AND school_address = 'Jl. K.H. Agus Salim No. 25, Jember, Jawa Timur 68131'"
    ).run('Jalan Kertanegara 1 no 9, Jember');
  }

  const studentCount = db.prepare('SELECT COUNT(*) as count FROM students').get() as { count: number };
  if (studentCount.count === 0) {
    const now = new Date().toISOString();
    const insertStudent = db.prepare(
      'INSERT INTO students (nipd, full_name, class_level, created_at) VALUES (?, ?, ?, ?)'
    );
    const sampleStudents: Array<[string, string, 'VII' | 'VIII' | 'IX']> = [
      ['2607001', 'Daniel Kristianto', 'VII'],
      ['2607002', 'Clarissa Nathania Wijaya', 'VII'],
      ['2608001', 'Matthew Christian Santoso', 'VIII'],
      ['2608002', 'Felicia Grace Tanoto', 'VIII'],
      ['2609001', 'Joshua Immanuel Prasetyo', 'IX'],
      ['2609002', 'Evelyn Abigail Susanto', 'IX'],
    ];
    for (const [nipd, name, cls] of sampleStudents) {
      insertStudent.run(nipd, name, cls, now);
    }
  }

  const examCount = db.prepare('SELECT COUNT(*) as count FROM exams').get() as { count: number };
  if (examCount.count === 0) {
    const now = new Date().toISOString();
    const examInfo = db
      .prepare(
        `INSERT INTO exams (title, exam_code, class_level, duration_minutes, is_active, shuffle_questions, created_by, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        'Asesmen Sumatif Informatika — Berpikir Komputasional & Sistem Komputer',
        'INF-ALETHEIA-01',
        'ALL',
        45,
        1,
        0,
        null,
        now
      );
    const examId = Number(examInfo.lastInsertRowid);

    const insertQ = db.prepare(
      `INSERT INTO questions (exam_id, order_index, type, prompt_text, prompt_image, options_json, answer_key_json, explanation, points)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );

    // 1. Pilihan Ganda
    insertQ.run(
      examId,
      1,
      'pilihan_ganda',
      'Dalam berpikir komputasional, proses memecah masalah besar dan kompleks menjadi bagian-bagian kecil yang lebih mudah diselesaikan disebut...',
      null,
      JSON.stringify({
        choices: [
          { id: 'a', text: 'Abstraksi (Abstraction)' },
          { id: 'b', text: 'Dekomposisi (Decomposition)' },
          { id: 'c', text: 'Pengenalan Pola (Pattern Recognition)' },
          { id: 'd', text: 'Algoritma (Algorithm)' },
        ],
      }),
      JSON.stringify({ correctChoiceId: 'b' }),
      'Dekomposisi adalah langkah memecah persoalan kompleks menjadi sub-masalah yang lebih kecil dan terkelola.',
      15
    );

    // 2. Benar / Salah
    insertQ.run(
      examId,
      2,
      'benar_salah',
      'Pernyataan: RAM (Random Access Memory) bersifat non-volatile sehingga semua data di dalamnya tetap tersimpan secara permanen meskipun komputer dimatikan.',
      null,
      JSON.stringify({}),
      JSON.stringify({ correctBoolean: false }),
      'Salah. RAM bersifat volatile, artinya data akan hilang ketika aliran listrik dimatikan. Penyimpanan permanen dilakukan oleh SSD/HDD.',
      15
    );

    // 3. Menjodohkan
    insertQ.run(
      examId,
      3,
      'menjodohkan',
      'Jodohkan perangkat keras komputer di sebelah kiri dengan fungsinya yang tepat di sebelah kanan.',
      null,
      JSON.stringify({
        leftItems: [
          { id: 'l1', text: 'CPU (Processor)' },
          { id: 'l2', text: 'Keyboard' },
          { id: 'l3', text: 'Monitor' },
        ],
        rightItems: [
          { id: 'r1', text: 'Perangkat keluaran (Output) tampilan visual' },
          { id: 'r2', text: 'Otak komputer untuk memproses instruksi' },
          { id: 'r3', text: 'Perangkat masukan (Input) karakter teks' },
        ],
      }),
      JSON.stringify({
        pairs: {
          l1: 'r2',
          l2: 'r3',
          l3: 'r1',
        },
      }),
      'CPU memproses instruksi, Keyboard adalah perangkat input, dan Monitor adalah perangkat output visual.',
      20
    );

    // 4. Mengurutkan
    insertQ.run(
      examId,
      4,
      'mengurutkan',
      'Urutkan langkah-langkah algoritma membuat teh manis panas secara runtut dari awal hingga akhir.',
      null,
      JSON.stringify({
        orderItems: [
          { id: 'o3', text: 'Tuangkan air panas ke dalam gelas dan aduk hingga larut' },
          { id: 'o1', text: 'Siapkan gelas, sendok, teh celup, gula, dan air panas' },
          { id: 'o4', text: 'Teh manis panas siap disajikan' },
          { id: 'o2', text: 'Masukkan kantong teh celup dan gula secukupnya ke gelas' },
        ],
      }),
      JSON.stringify({
        correctOrder: ['o1', 'o2', 'o3', 'o4'],
      }),
      'Urutan logis: persiapan alat/bahan -> memasukkan teh dan gula -> menuangkan air panas & mengaduk -> penyajian.',
      20
    );

    // 5. Esai Singkat
    insertQ.run(
      examId,
      5,
      'esai',
      'Konversikan bilangan biner 1010 menjadi bilangan desimal. Tuliskan angka hasilnya saja atau beserta cara singkatnya.',
      null,
      JSON.stringify({ hint: 'Ingat nilai tempat biner: 8, 4, 2, 1' }),
      JSON.stringify({
        rubric: 'Siswa menjawab 10 (sepuluh) dari perhitungan (1x8)+(0x4)+(1x2)+(0x1)=10.',
        sampleAnswer: '10',
      }),
      '1010 biner = (1 × 2³) + (0 × 2²) + (1 × 2¹) + (0 × 2⁰) = 8 + 0 + 2 + 0 = 10.',
      15
    );

    // 6. Uraian
    insertQ.run(
      examId,
      6,
      'uraian',
      'Jelaskan perbedaan antara perangkat lunak sistem operasi (Operating System) dan perangkat lunak aplikasi (Application Software), serta berikan masing-masing 2 contohnya!',
      null,
      JSON.stringify({ hint: 'Jelaskan fungsi utama masing-masing lalu sebutkan contoh nyata.' }),
      JSON.stringify({
        rubric:
          'Menjelaskan sistem operasi sebagai pengelola sumber daya perangkat keras dan jembatan aplikasi (contoh: Windows, Linux, macOS, Android) serta perangkat lunak aplikasi sebagai program untuk tugas spesifik pengguna (contoh: Microsoft Word, Google Chrome, Scratch).',
        sampleAnswer:
          'Sistem operasi adalah perangkat lunak utama yang mengatur perangkat keras dan menjalankan aplikasi (contoh: Windows, Linux). Perangkat lunak aplikasi adalah program untuk membantu pekerjaan spesifik pengguna (contoh: Microsoft Word, Google Chrome).',
      }),
      'Sistem operasi mengelola hardware & software dasar; aplikasi membantu tugas spesifik pengguna.',
      15
    );
  }
}
