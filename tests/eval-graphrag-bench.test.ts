import { describe, expect, it } from 'vitest';
import { mapGraphRagBenchTask, splitCorpusEntry } from '../src/eval/packs/graphrag-bench.js';

describe('real-graphrag-bench recipe helpers', () => {
  it('splits flat prose into sentence-aligned markdown sections and maps task types cleanly', () => {
    const text = [
      'Basal cell carcinoma is the most common type of skin cancer in the United States.',
      'Fair skin and UV radiation are independent risk factors for basal cell carcinoma.',
      'Organ transplant patients receiving immune suppression face elevated risk of skin cancer.',
      'Mohs surgery is frequently recommended for high-risk facial lesions.',
    ].join(' ');
    const sections = splitCorpusEntry({ corpus_name: 'Medical', context: text }, 'medical', 180);
    expect(sections.length).toBeGreaterThanOrEqual(2);
    expect(sections[0].text.startsWith('# Medical — Section 01')).toBe(true);

    const factTask = mapGraphRagBenchTask(
      {
        id: 'Medical-001',
        source: 'Medical',
        question: 'What is the most common type of skin cancer?',
        answer: 'Basal cell carcinoma',
        question_type: 'Fact Retrieval',
        evidence: ['Basal cell carcinoma is the most common type of skin cancer.'],
      },
      'medical',
      sections,
      false,
    );
    expect(factTask?.type).toBe('single-hop');
    expect(factTask?.scoring).toBe('judge');
    expect(factTask?.evidence?.[0]?.doc).toBe(sections[0].path);

    const summaryTask = mapGraphRagBenchTask(
      {
        id: 'Medical-002',
        source: 'Medical',
        question: 'What are the main risk factors for basal cell carcinoma?',
        answer: 'Fair skin, UV radiation, and immune suppression from organ transplant.',
        question_type: 'Contextual Summarize',
        evidence: [
          'Fair skin is a risk factor.',
          'UV radiation increases risk.',
          'Immune suppression from organ transplant elevates risk.',
        ],
      },
      'medical',
      sections,
      false,
    );
    expect(summaryTask?.type).toBe('global');
    expect(summaryTask?.scoring).toBe('keypoints');
    expect(summaryTask?.keypoints).toHaveLength(3);

    const creativeSkipped = mapGraphRagBenchTask(
      {
        id: 'Medical-003',
        source: 'Medical',
        question: 'Write a pamphlet for patients.',
        answer: 'Sample pamphlet text.',
        question_type: 'Creative Generation',
      },
      'medical',
      sections,
      false,
    );
    expect(creativeSkipped).toBeNull();
  });
});
