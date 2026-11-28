import { GoogleGenAI, Type } from '@google/genai';
import type { QuestionAnswerKey, QuestionOptions, QuestionType } from '../src/types';

function getAIClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    throw new Error('GEMINI_API_KEY belum dikonfigurasi pada Secrets server.');
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

export interface GeneratedQuestionDraft {
  type: QuestionType;
  prompt_text: string;
  options: QuestionOptions;
  answer_key: QuestionAnswerKey;
  explanation: string;
  points: number;
}

export async function parseDocumentToQuestions(params: {
  pdfBase64?: string;
  textContent?: string;
  instruction?: string;
  defaultPoints?: number;
}): Promise<GeneratedQuestionDraft[]> {
  const ai = getAIClient();
  const defaultPoints = params.defaultPoints ?? 10;

  const systemPrompt = `Anda adalah asisten pembuat soal CBT mata pelajaran Informatika SMP (Kelas VII, VIII, IX).
Tugas Anda: ekstrak atau buat soal ujian dari dokumen yang diberikan ke dalam format JSON terstruktur dengan 6 jenis soal yang didukung:
1. "pilihan_ganda": isi options.choices (array {id: "a"|"b"|"c"|"d", text}) dan answer_key.correctChoiceId ("a"|"b"|"c"|"d").
2. "benar_salah": pernyataan Benar atau Salah, isi answer_key.correctBoolean (true atau false).
3. "menjodohkan": isi options.leftItems (array {id: "l1", text}), options.rightItems (array {id: "r1", text}), dan answer_key.pairs (array of {leftId, rightId} dalam response -> akan dipetakan).
4. "mengurutkan": isi options.orderItems (array {id: "o1", text} dalam urutan acak/tampilan) dan answer_key.correctOrder (array string ID urutan benar).
5. "esai": soal jawaban singkat, isi answer_key.sampleAnswer dan answer_key.rubric.
6. "uraian": soal jawaban panjang/penjelasan, isi answer_key.sampleAnswer dan answer_key.rubric.

Pastikan seluruh teks soal dalam bahasa Indonesia yang jelas, rapi, dan sesuai isi dokumen. Jika dokumen sudah berisi soal, pertahankan soal-soal tersebut dan petakan jenisnya secara akurat.`;

  const userInstruction =
    params.instruction?.trim() ||
    'Ekstrak seluruh soal yang ada di dokumen ini beserta kunci jawabannya. Jika dokumen berupa materi bacaan, buatkan soal variatif (Pilihan Ganda, Benar/Salah, Menjodohkan, Mengurutkan, Esai, dan Uraian) berdasarkan materi tersebut.';

  const parts: Array<{ text: string } | { inlineData: { mimeType: string; data: string } }> = [];
  if (params.pdfBase64) {
    parts.push({
      inlineData: {
        mimeType: 'application/pdf',
        data: params.pdfBase64,
      },
    });
  }
  if (params.textContent) {
    parts.push({
      text: `Isi Dokumen:\n${params.textContent.slice(0, 60000)}`,
    });
  }
  parts.push({ text: userInstruction });

  const response = await ai.models.generateContent({
    model: 'gemini-4-hydrogen',
    contents: { parts },
    config: {
      systemInstruction: systemPrompt,
      responseMimeType: 'application/json',
      responseSchema: {
        type: Type.ARRAY,
        items: {
          type: Type.OBJECT,
          properties: {
            type: {
              type: Type.STRING,
              description:
                'Harus salah satu dari: pilihan_ganda, benar_salah, menjodohkan, mengurutkan, esai, uraian',
            },
            prompt_text: { type: Type.STRING },
            points: { type: Type.NUMBER },
            explanation: { type: Type.STRING },
            choices: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  id: { type: Type.STRING },
                  text: { type: Type.STRING },
                },
                required: ['id', 'text'],
              },
            },
            correctChoiceId: { type: Type.STRING },
            correctBoolean: { type: Type.BOOLEAN },
            leftItems: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  id: { type: Type.STRING },
                  text: { type: Type.STRING },
                },
                required: ['id', 'text'],
              },
            },
            rightItems: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  id: { type: Type.STRING },
                  text: { type: Type.STRING },
                },
                required: ['id', 'text'],
              },
            },
            pairsList: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  leftId: { type: Type.STRING },
                  rightId: { type: Type.STRING },
                },
                required: ['leftId', 'rightId'],
              },
            },
            orderItems: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  id: { type: Type.STRING },
                  text: { type: Type.STRING },
                },
                required: ['id', 'text'],
              },
            },
            correctOrder: {
              type: Type.ARRAY,
              items: { type: Type.STRING },
            },
            sampleAnswer: { type: Type.STRING },
            rubric: { type: Type.STRING },
          },
          required: ['type', 'prompt_text'],
        },
      },
    },
  });

  const rawText = (response.text ?? '[]').trim();
  const parsed = JSON.parse(rawText) as Array<Record<string, any>>;

  const validTypes: QuestionType[] = [
    'pilihan_ganda',
    'benar_salah',
    'menjodohkan',
    'mengurutkan',
    'esai',
    'uraian',
  ];

  return parsed.map((item) => {
    const qType: QuestionType = validTypes.includes(item.type) ? item.type : 'pilihan_ganda';
    const options: QuestionOptions = {};
    const answer_key: QuestionAnswerKey = {};

    if (qType === 'pilihan_ganda') {
      options.choices =
        Array.isArray(item.choices) && item.choices.length > 0
          ? item.choices.map((c: any, idx: number) => ({
              id: String(c.id || String.fromCharCode(97 + idx)).toLowerCase(),
              text: String(c.text || ''),
            }))
          : [
              { id: 'a', text: 'Pilihan A' },
              { id: 'b', text: 'Pilihan B' },
              { id: 'c', text: 'Pilihan C' },
              { id: 'd', text: 'Pilihan D' },
            ];
      answer_key.correctChoiceId = String(item.correctChoiceId || options.choices[0].id).toLowerCase();
    } else if (qType === 'benar_salah') {
      answer_key.correctBoolean = Boolean(item.correctBoolean);
    } else if (qType === 'menjodohkan') {
      options.leftItems = Array.isArray(item.leftItems) ? item.leftItems : [];
      options.rightItems = Array.isArray(item.rightItems) ? item.rightItems : [];
      const pairsMap: Record<string, string> = {};
      if (Array.isArray(item.pairsList)) {
        for (const p of item.pairsList) {
          if (p.leftId && p.rightId) {
            pairsMap[String(p.leftId)] = String(p.rightId);
          }
        }
      }
      answer_key.pairs = pairsMap;
    } else if (qType === 'mengurutkan') {
      options.orderItems = Array.isArray(item.orderItems) ? item.orderItems : [];
      answer_key.correctOrder = Array.isArray(item.correctOrder)
        ? item.correctOrder.map(String)
        : options.orderItems.map((o) => o.id);
    } else {
      answer_key.sampleAnswer = String(item.sampleAnswer || '');
      answer_key.rubric = String(item.rubric || item.sampleAnswer || '');
    }

    return {
      type: qType,
      prompt_text: String(item.prompt_text || '').trim(),
      options,
      answer_key,
      explanation: String(item.explanation || '').trim(),
      points: typeof item.points === 'number' && item.points > 0 ? item.points : defaultPoints,
    };
  });
}

export async function gradeOpenAnswerWithAI(params: {
  questionPrompt: string;
  questionType: 'esai' | 'uraian';
  rubric: string;
  sampleAnswer: string;
  studentAnswer: string;
  maxPoints: number;
}): Promise<{ pointsEarned: number; isCorrect: boolean; feedback: string }> {
  const trimmed = params.studentAnswer.trim();
  if (!trimmed) {
    return {
      pointsEarned: 0,
      isCorrect: false,
      feedback: 'Tidak ada jawaban yang diisi oleh murid.',
    };
  }

  const ai = getAIClient();

  const response = await ai.models.generateContent({
    model: 'gemini-4-hydrogen',
    contents: `Evaluasi jawaban murid SMP pada soal ${params.questionType === 'esai' ? 'Esai Singkat' : 'Uraian'} berikut.

Pertanyaan: ${params.questionPrompt}
Kunci / Contoh Jawaban: ${params.sampleAnswer || '-'}
Rubrik Penilaian: ${params.rubric || '-'}
Skor Maksimal: ${params.maxPoints}

Jawaban Murid:
"${trimmed}"

Berikan skor dari 0 sampai ${params.maxPoints}, tentukan apakah jawaban dianggap benar/lulus (isCorrect: true jika skor >= 60% dari skor maksimal), dan berikan catatan koreksi singkat dalam bahasa Indonesia (maksimal 2 kalimat).`,
    config: {
      systemInstruction:
        'Anda adalah guru Informatika SMP Kristen Aletheia Jember yang objektif, adil, dan teliti dalam mengoreksi jawaban esai maupun uraian murid.',
      responseMimeType: 'application/json',
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          pointsEarned: { type: Type.NUMBER },
          isCorrect: { type: Type.BOOLEAN },
          feedback: { type: Type.STRING },
        },
        required: ['pointsEarned', 'isCorrect', 'feedback'],
      },
    },
  });

  const data = JSON.parse((response.text ?? '{}').trim()) as {
    pointsEarned?: number;
    isCorrect?: boolean;
    feedback?: string;
  };

  const clampedScore = Math.max(
    0,
    Math.min(params.maxPoints, Math.round((Number(data.pointsEarned ?? 0) + Number.EPSILON) * 10) / 10)
  );
  const isCorrect =
    typeof data.isCorrect === 'boolean' ? data.isCorrect : clampedScore >= params.maxPoints * 0.6;

  return {
    pointsEarned: clampedScore,
    isCorrect,
    feedback: String(data.feedback || 'Dikoreksi otomatis oleh AI.'),
  };
}
