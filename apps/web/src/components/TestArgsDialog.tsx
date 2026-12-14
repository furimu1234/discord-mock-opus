import {
  resolveTestArgs,
  testArgOptions,
  type TestArgDefinition,
  type TestArgDefinitions,
  type TestArgValue,
} from '@dismock/server/constants';
import { type FormEvent, useEffect, useMemo, useState } from 'react';
import { Select } from './Select';

/** 入力欄の値。数値と文字列は入力した文字列のまま持ち、確かめるときに定義の種類にそろえる。 */
type Inputs = Record<string, string | boolean>;

/** 入力欄の最初の値。定義の既定値で、数値の既定値がなければ空にする。 */
function initialInput(definition: TestArgDefinition): string | boolean {
  switch (definition.type) {
    case 'number':
      return definition.default === undefined ? '' : String(definition.default);
    case 'boolean':
      return definition.default ?? false;
    case 'select':
      return definition.default ?? testArgOptions(definition)[0]?.value ?? '';
    default:
      return definition.default ?? '';
  }
}

/** 数値の範囲を、入力欄の下に出す説明にする。 */
function numberHint(definition: TestArgDefinition): string | undefined {
  if (definition.type !== 'number') return undefined;
  const parts = [
    definition.integer ? '整数' : undefined,
    definition.min !== undefined ? `${definition.min} 以上` : undefined,
    definition.max !== undefined ? `${definition.max} 以下` : undefined,
  ].filter(Boolean);
  return parts.length > 0 ? parts.join('、') : undefined;
}

/** テストの引数の値を「名前=値」で並べる。定義に `label` があればその名前で表示する。 */
export function formatArgValues(values: Record<string, TestArgValue> | undefined, definitions?: TestArgDefinitions): string {
  return Object.entries(values ?? {})
    .map(([name, value]) => `${definitions?.[name]?.label ?? name}=${String(value)}`)
    .join(', ');
}

/**
 * 引数のあるテストを 1 件だけ実行するときに、引数の値を入力するモーダル。
 * 入力欄には既定値を入れて開き、正しくない値があるうちは実行できない。
 */
export function TestArgsDialog({ test, onRun, onClose }: {
  test: { name: string; args: TestArgDefinitions };
  onRun: (values: Record<string, TestArgValue>) => void;
  onClose: () => void;
}) {
  const entries = Object.entries(test.args);
  const [inputs, setInputs] = useState<Inputs>(() => Object.fromEntries(entries.map(([name, definition]) => [name, initialInput(definition)])));
  const { values, errors } = useMemo(() => resolveTestArgs(test.args, inputs), [test.args, inputs]);
  const invalid = Object.keys(errors).length > 0;

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const set = (name: string, value: string | boolean) => setInputs((current) => ({ ...current, [name]: value }));
  const reset = () => setInputs(Object.fromEntries(entries.map(([name, definition]) => [name, initialInput(definition)])));
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!invalid) onRun(values);
  };

  return (
    <div className="overlay" onClick={onClose}>
      <form className="dialog test-args-dialog" role="dialog" aria-label={`${test.name} の引数`} onSubmit={submit} onClick={(event) => event.stopPropagation()}>
        <h2>{test.name}</h2>
        <p className="dialog-message">引数を指定して実行します。</p>
        <div className="dialog-body">
          {entries.map(([name, definition], index) => {
            const label = definition.label ?? name;
            const error = errors[name];
            const hint = definition.description ?? numberHint(definition);
            const input = inputs[name];
            if (definition.type === 'boolean') {
              return (
                <div key={name} className="field">
                  <label className="check-label">
                    <input type="checkbox" autoFocus={index === 0} checked={input === true} onChange={(event) => set(name, event.target.checked)} />
                    {label}
                  </label>
                  {hint && <small className="field-description">{hint}</small>}
                </div>
              );
            }
            return (
              <div key={name} className={error ? 'field invalid' : 'field'}>
                <span>{label}</span>
                {definition.type === 'select' ? (
                  <Select label={label} value={String(input)} onChange={(value) => set(name, value)}
                    options={testArgOptions(definition)} />
                ) : (
                  <input autoFocus={index === 0} aria-label={label} aria-invalid={Boolean(error)} value={String(input)}
                    type={definition.type === 'number' ? 'number' : 'text'}
                    inputMode={definition.type === 'number' ? (definition.integer ? 'numeric' : 'decimal') : undefined}
                    min={definition.type === 'number' ? definition.min : undefined}
                    max={definition.type === 'number' ? definition.max : undefined}
                    step={definition.type === 'number' ? (definition.integer ? 1 : 'any') : undefined}
                    placeholder={definition.type === 'string' ? definition.placeholder : undefined}
                    onChange={(event) => set(name, event.target.value)} />
                )}
                {error ? <small className="field-error" role="alert">{error}</small> : hint && <small className="field-description">{hint}</small>}
              </div>
            );
          })}
        </div>
        <div className="dialog-actions">
          <button type="button" className="button secondary dialog-note-button" onClick={reset}>既定値に戻す</button>
          <button type="button" className="button secondary" onClick={onClose}>キャンセル</button>
          <button type="submit" className="button primary" disabled={invalid}>▶ 実行</button>
        </div>
      </form>
    </div>
  );
}
