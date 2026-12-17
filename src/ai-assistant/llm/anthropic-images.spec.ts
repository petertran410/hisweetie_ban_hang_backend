import { toAnthropicMessages } from './anthropic-chat-client';
import { toOpenAiMessages } from './openai-chat-client';

describe('toAnthropicMessages: ảnh', () => {
  it('tin user có ảnh → khối image (base64) trước khối text', () => {
    const { messages } = toAnthropicMessages([
      { role: 'system', content: 'sys' },
      {
        role: 'user',
        content: 'Đọc ảnh',
        images: [{ mediaType: 'image/png', data: 'AAAA' }],
      },
    ]);
    expect(messages).toEqual([
      {
        role: 'user',
        content: [
          {
            type: 'image',
            source: { type: 'base64', media_type: 'image/png', data: 'AAAA' },
          },
          { type: 'text', text: 'Đọc ảnh' },
        ],
      },
    ]);
  });
});

describe('tài liệu kèm câu hỏi', () => {
  const documents = [
    { name: 'bao-gia.pdf', kind: 'pdf' as const, data: 'JVBE' },
    { name: 'don.xlsx', kind: 'text' as const, text: 'Mã\tSL' },
  ];

  it('Claude: khối document (PDF base64 / chữ) trước ảnh và câu hỏi', () => {
    const { messages } = toAnthropicMessages([
      {
        role: 'user',
        content: 'Tóm tắt',
        images: [{ mediaType: 'image/png', data: 'AAAA' }],
        documents,
      },
    ]);
    expect(messages[0].content).toEqual([
      {
        type: 'document',
        title: 'bao-gia.pdf',
        source: {
          type: 'base64',
          media_type: 'application/pdf',
          data: 'JVBE',
        },
      },
      {
        type: 'document',
        title: 'don.xlsx',
        source: { type: 'text', media_type: 'text/plain', data: 'Mã\tSL' },
      },
      {
        type: 'image',
        source: { type: 'base64', media_type: 'image/png', data: 'AAAA' },
      },
      { type: 'text', text: 'Tóm tắt' },
    ]);
  });

  it('cổng OpenAI: chữ tài liệu đứng trước câu hỏi, PDF chỉ được báo là có', () => {
    expect(
      toOpenAiMessages([{ role: 'user', content: 'Tóm tắt', documents }]),
    ).toEqual([
      {
        role: 'user',
        content:
          '[Tài liệu PDF "bao-gia.pdf": model này không đọc được PDF — hãy nói người dùng biết.]\n\n' +
          '<tai_lieu ten="don.xlsx">\nMã\tSL\n</tai_lieu>\n\nTóm tắt',
      },
    ]);
  });
});
