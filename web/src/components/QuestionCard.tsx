import { useState, type CSSProperties } from 'react';
import type { AskQuestion, QuestionRequest } from '../../../shared/types';

export interface QuestionCardProps {
  request: QuestionRequest;
  onSubmit(answers: Record<string, string>): void;
}

const cardStyle: CSSProperties = {
  background: 'var(--raised)',
  border: '1px solid var(--line-strong)',
  borderLeft: '3px solid var(--accent)',
  borderRadius: 6,
  overflow: 'hidden',
};

const headerStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 8,
  padding: '7px 10px',
  background: 'var(--panel)',
  borderBottom: '1px solid var(--line)',
};

const chipStyle: CSSProperties = {
  flex: 'none',
  fontSize: 11,
  lineHeight: '16px',
  padding: '0 6px',
  borderRadius: 3,
  border: '1px solid rgba(108, 155, 255, 0.45)',
  background: 'var(--accent-soft)',
  color: 'var(--accent)',
};

const headerChipStyle: CSSProperties = {
  flex: 'none',
  fontSize: 11,
  lineHeight: '18px',
  padding: '0 6px',
  borderRadius: 3,
  border: '1px solid var(--line-strong)',
  background: 'var(--bg)',
  color: 'var(--muted)',
};

const questionSectionStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 6,
  padding: '9px 12px',
  borderTop: '1px solid var(--line)',
};

const questionTextStyle: CSSProperties = {
  flex: 1,
  minWidth: 0,
  fontSize: 13,
  fontWeight: 600,
  color: 'var(--text)',
};

const multiHintStyle: CSSProperties = {
  flex: 'none',
  fontSize: 11,
  color: 'var(--faint)',
};

const optionLabelStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'flex-start',
  gap: 8,
  padding: '5px 8px',
  borderRadius: 4,
  cursor: 'pointer',
  fontSize: 12.5,
};

const optionPreviewStyle: CSSProperties = {
  marginTop: 3,
  padding: '4px 6px',
  background: 'var(--bg)',
  border: '1px solid var(--line)',
  borderRadius: 3,
  fontFamily: 'var(--mono)',
  fontSize: 11.5,
  lineHeight: 1.5,
  color: 'var(--text-dim)',
  whiteSpace: 'pre-wrap',
  wordBreak: 'break-word',
};

const otherRowStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 8,
  marginTop: 2,
};

const otherLabelStyle: CSSProperties = {
  flex: 'none',
  fontSize: 12.5,
  color: 'var(--muted)',
};

const otherInputStyle: CSSProperties = {
  flex: 1,
  minWidth: 0,
  background: 'var(--bg)',
  color: 'var(--text)',
  border: '1px solid var(--line)',
  borderRadius: 4,
  padding: '5px 8px',
  fontSize: 12.5,
};

const labelStyle: CSSProperties = {
  fontSize: 11,
  color: 'var(--faint)',
};

const summaryStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 3,
  padding: '8px 12px',
  background: 'var(--panel)',
  borderTop: '1px solid var(--line)',
};

const summaryRowStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'baseline',
  gap: 8,
  fontSize: 12,
};

const footerStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 10,
  padding: '9px 12px',
  background: 'var(--panel)',
  borderTop: '1px solid var(--line)',
};

/**
 * 提问卡：单选/多选 + 每题「其他」自由文本行；答案按完整题干作为键，
 * 多选以「, 」连接（与 SDK AskUserQuestion 的 answers 形状一致）。
 * 「其他」文本覆盖该题已选项；重新点选可清掉「其他」。
 */
export default function QuestionCard({ request, onSubmit }: QuestionCardProps) {
  const [selections, setSelections] = useState<Record<string, string[]>>({});
  const [customText, setCustomText] = useState<Record<string, string>>({});
  const [submitted, setSubmitted] = useState(false);

  const answerOf = (question: AskQuestion): string => {
    const custom = (customText[question.question] ?? '').trim();
    if (custom.length > 0) {
      return custom;
    }
    const selected = selections[question.question] ?? [];
    if (question.multiSelect) {
      return question.options
        .filter((option) => selected.includes(option.label))
        .map((option) => option.label)
        .join(', ');
    }
    return selected[0] ?? '';
  };

  const answeredCount = request.questions.filter((question) => answerOf(question).length > 0).length;
  const allAnswered = answeredCount === request.questions.length;

  const chooseOption = (question: AskQuestion, label: string): void => {
    setCustomText((current) => {
      if ((current[question.question] ?? '').length === 0) {
        return current;
      }
      return { ...current, [question.question]: '' };
    });
    setSelections((current) => {
      if (!question.multiSelect) {
        return { ...current, [question.question]: [label] };
      }
      const existing = current[question.question] ?? [];
      const next = existing.includes(label)
        ? existing.filter((entry) => entry !== label)
        : [...existing, label];
      return { ...current, [question.question]: next };
    });
  };

  const changeCustom = (question: AskQuestion, value: string): void => {
    setCustomText((current) => ({ ...current, [question.question]: value }));
    if (value.trim().length > 0) {
      setSelections((current) => {
        if ((current[question.question] ?? []).length === 0) {
          return current;
        }
        return { ...current, [question.question]: [] };
      });
    }
  };

  const handleSubmit = (): void => {
    if (submitted || !allAnswered) {
      return;
    }
    const answers: Record<string, string> = {};
    for (const question of request.questions) {
      answers[question.question] = answerOf(question);
    }
    setSubmitted(true);
    onSubmit(answers);
  };

  return (
    <article aria-label="提问请求" style={cardStyle}>
      <header style={headerStyle}>
        <span style={chipStyle}>待回答</span>
        <span style={{ minWidth: 0, flex: 1, fontSize: 12.5, color: 'var(--text-dim)' }}>
          Claude 需要你的选择
        </span>
        <span style={{ flex: 'none', fontSize: 11, color: 'var(--faint)' }}>
          {answeredCount}/{request.questions.length}
        </span>
      </header>

      {request.questions.map((question, questionIndex) => (
        <section
          key={question.question}
          aria-label={`问题：${question.question}`}
          style={questionSectionStyle}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <span style={headerChipStyle}>{question.header}</span>
            <span style={questionTextStyle}>{question.question}</span>
            {question.multiSelect && <span style={multiHintStyle}>可多选</span>}
          </div>

          {question.options.map((option) => {
            const selected = (selections[question.question] ?? []).includes(option.label);
            return (
              <label
                key={option.label}
                style={{
                  ...optionLabelStyle,
                  background: selected ? 'var(--accent-soft)' : 'transparent',
                  border: `1px solid ${selected ? 'var(--line-strong)' : 'transparent'}`,
                }}
              >
                <input
                  type={question.multiSelect ? 'checkbox' : 'radio'}
                  name={`question-${questionIndex}`}
                  aria-label={option.label}
                  checked={selected}
                  disabled={submitted}
                  onChange={() => chooseOption(question, option.label)}
                  style={{ flex: 'none', marginTop: 3 }}
                />
                <span style={{ minWidth: 0, flex: 1 }}>
                  <span style={{ display: 'block', color: 'var(--text)' }}>{option.label}</span>
                  {option.description.length > 0 && (
                    <span style={{ display: 'block', fontSize: 11.5, color: 'var(--muted)' }}>
                      {option.description}
                    </span>
                  )}
                  {option.preview !== undefined && option.preview.length > 0 && (
                    <span style={{ ...optionPreviewStyle, display: 'block' }}>{option.preview}</span>
                  )}
                </span>
              </label>
            );
          })}

          <div style={otherRowStyle}>
            <span style={otherLabelStyle}>其他</span>
            <input
              type="text"
              aria-label={`其他：${question.question}`}
              placeholder="自定义回答…"
              value={customText[question.question] ?? ''}
              disabled={submitted}
              onChange={(event) => changeCustom(question, event.target.value)}
              style={otherInputStyle}
            />
          </div>
        </section>
      ))}

      <div aria-label="回答摘要" style={summaryStyle}>
        <span style={labelStyle}>回答摘要</span>
        {request.questions.map((question) => {
          const answer = answerOf(question);
          return (
            <div key={question.question} style={summaryRowStyle}>
              <span style={{ flex: 'none', color: 'var(--faint)' }}>{question.header}</span>
              <span
                style={{
                  minWidth: 0,
                  flex: 1,
                  color: answer.length > 0 ? 'var(--text-dim)' : 'var(--faint)',
                  wordBreak: 'break-word',
                }}
              >
                {answer.length > 0 ? answer : '未回答'}
              </span>
            </div>
          );
        })}
      </div>

      <footer style={footerStyle}>
        {!allAnswered && (
          <span style={{ marginRight: 'auto', fontSize: 11.5, color: 'var(--warn)' }}>
            请为每一道题选择或填写答案
          </span>
        )}
        <button
          type="button"
          disabled={submitted || !allAnswered}
          onClick={handleSubmit}
          style={{
            marginLeft: allAnswered ? 'auto' : undefined,
            borderRadius: 4,
            padding: '6px 14px',
            fontSize: 12.5,
            border: '1px solid var(--line-strong)',
            background: allAnswered && !submitted ? 'var(--accent-soft)' : 'var(--raised)',
            color: allAnswered && !submitted ? 'var(--accent)' : 'var(--faint)',
            cursor: allAnswered && !submitted ? 'pointer' : 'default',
          }}
        >
          提交回答
        </button>
      </footer>
    </article>
  );
}
