import { t } from '../i18n/index.js';

/** The most characters of a stranger's words on one line of ours. */
const REASON_MAX = 200;

/** Words someone else wrote, for one line of ours: no control or direction characters, one line, `max` characters. */
export function strangersWords(text: string, max = REASON_MAX): string {
    const line = [
        ...text
            .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, ' ')
            .replace(/[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '')
            .replace(/\s+/g, ' ')
            .trim(),
    ];
    return line.length > max ? `${line.slice(0, max - 1).join('').trimEnd()}…` : line.join('');
}

/** What a service wrote with its refusal, quoted; '' for none, and for a bare condition (`not-allowed`), which is no words of its. */
export function quotedWords(text: string): string {
    const said = /^\s*[a-z]+(-[a-z]+)*\s*$/.test(text) ? '' : strangersWords(text);
    return said ? t('“{text}”', { text: said }) : '';
}
