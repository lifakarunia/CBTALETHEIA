export type ClassLevel = 'VII' | 'VIII' | 'IX';

export type QuestionType =
  | 'pilihan_ganda'
  | 'benar_salah'
  | 'menjodohkan'
  | 'mengurutkan'
  | 'esai'
  | 'uraian';

export const QUESTION_TYPE_LABELS: Record<QuestionType, string> = {
  pilihan_ganda: 'Pilihan Ganda',
  benar_salah: 'Benar / Salah',
  menjodohkan: 'Menjodohkan',
  mengurutkan: 'Mengurutkan',
  esai: 'Esai Singkat',
  uraian: 'Uraian',
};

export interface SchoolSettings {
  id: number;
  school_name: string;
  school_address: string;
  school_phone: string;
  subject_name: string;
  academic_year: string;
  headmaster_name: string;
  logo_path: string;
  kop_image_path: string | null;
  spreadsheet_webhook_url: string | null;
}

export interface StaffUser {
  id: number;
  username: string;
  full_name: string;
  role: 'admin' | 'teacher';
  subject: string;
  active: number;
  created_at: string;
}

export interface StudentRecord {
  id: number;
  nipd: string;
  full_name: string;
  class_level: ClassLevel;
  created_at: string;
}

export interface MultipleChoiceOption {
  id: string;
  text: string;
  image?: string | null;
}

export interface MatchingItem {
  id: string;
  text: string;
  image?: string | null;
}

export interface OrderingItem {
  id: string;
  text: string;
}

export interface QuestionOptions {
  choices?: MultipleChoiceOption[];
  leftItems?: MatchingItem[];
  rightItems?: MatchingItem[];
  orderItems?: OrderingItem[];
  hint?: string;
}

export interface QuestionAnswerKey {
  correctChoiceId?: string;
  correctBoolean?: boolean;
  pairs?: Record<string, string>;
  correctOrder?: string[];
  rubric?: string;
  sampleAnswer?: string;
}

export interface ExamQuestion {
  id: number;
  exam_id: number;
  order_index: number;
  type: QuestionType;
  prompt_text: string;
  prompt_image: string | null;
  options: QuestionOptions;
  answer_key?: QuestionAnswerKey;
  explanation?: string;
  points: number;
}

export interface ExamRecord {
  id: number;
  title: string;
  exam_code: string;
  class_level: ClassLevel | 'ALL';
  duration_minutes: number;
  is_active: number;
  shuffle_questions: number;
  created_by: number | null;
  created_at: string;
  question_count?: number;
  total_points?: number;
}

export interface StudentAnswerPayload {
  selectedChoiceId?: string;
  selectedBoolean?: boolean;
  pairs?: Record<string, string>;
  order?: string[];
  textAnswer?: string;
}

export interface MonitoringAttempt {
  attempt_id: number;
  exam_id: number;
  exam_title: string;
  exam_code: string;
  student_id: number;
  nipd: string;
  student_name: string;
  class_level: ClassLevel;
  status: 'in_progress' | 'submitted' | 'unlocked';
  started_at: string;
  submitted_at: string | null;
  duration_seconds: number;
  answered_count: number;
  correct_count: number;
  total_questions: number;
  total_score: number;
  max_score: number;
  cheat_count: number;
  relogin_attempts: number;
  unlock_count: number;
  current_question_index: number;
  last_heartbeat_at: string | null;
}

export interface CheatLogEntry {
  id: number;
  attempt_id: number | null;
  student_id: number;
  exam_id: number;
  nipd: string;
  student_name: string;
  class_level: ClassLevel;
  exam_code: string;
  event_type: string;
  detail: string;
  created_at: string;
}

export interface AttemptAnswerDetail {
  id: number;
  attempt_id: number;
  question_id: number;
  order_index: number;
  type: QuestionType;
  prompt_text: string;
  points: number;
  answer: StudentAnswerPayload;
  answer_key: QuestionAnswerKey;
  is_correct: number | null;
  points_earned: number;
  ai_feedback: string;
  graded_by: string;
}

export interface AuthSessionInfo {
  authenticated: boolean;
  principalType: 'admin' | 'teacher' | 'student' | null;
  deviceLockedPortal: 'staff' | 'student' | null;
  hasAdmin: boolean;
  envAdminConfigured: boolean;
  user?: {
    id: number;
    username?: string;
    nipd?: string;
    full_name: string;
    role: 'admin' | 'teacher' | 'student';
    class_level?: ClassLevel;
    subject?: string;
  };
}
