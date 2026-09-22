/*
 * QR Code generator library (TypeScript)
 *
 * Copyright (c) Project Nayuki. (MIT License)
 * https://www.nayuki.io/page/qr-code-generator-library
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy of
 * this software and associated documentation files (the "Software"), to deal in
 * the Software without restriction, including without limitation the rights to
 * use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of
 * the Software, and to permit persons to whom the Software is furnished to do so,
 * subject to the following conditions:
 * - The above copyright notice and this permission notice shall be included in
 *   all copies or substantial portions of the Software.
 * - The Software is provided "as is", without warranty of any kind, express or
 *   implied, including but not limited to the warranties of merchantability,
 *   fitness for a particular purpose and noninfringement. In no event shall the
 *   authors or copyright holders be liable for any claim, damages or other
 *   liability, whether in an action of contract, tort or otherwise, arising from,
 *   out of or in connection with the Software or the use or other dealings in the
 *   Software.
 */

/*
 * Vendored for the invitation sheet: the same library, at the same version,
 * as the Qt client's third_party/qrcodegen (C++), carried over line for line
 * so both clients draw the same code for the same link. Trimmed to what an
 * invitation needs -- the text encoder with its automatic segment choice and
 * automatic mask -- which is the C++ file's encodeText path; ECI and Kanji
 * segments and the explicit-version entry points are left out.
 */

type bit = number;
type byte = number;
type int = number;

/** The error correction level, in the order the tables are indexed. */
export class Ecc {
    static readonly LOW = new Ecc(0, 1);
    static readonly MEDIUM = new Ecc(1, 0);
    static readonly QUARTILE = new Ecc(2, 3);
    static readonly HIGH = new Ecc(3, 2);

    private constructor(
        /** Index into the tables below. */
        readonly ordinal: int,
        /** The two bits the format information carries. */
        readonly formatBits: int,
    ) {}
}

class Mode {
    static readonly NUMERIC = new Mode(0x1, [10, 12, 14]);
    static readonly ALPHANUMERIC = new Mode(0x2, [9, 11, 13]);
    static readonly BYTE = new Mode(0x4, [8, 16, 16]);

    private constructor(
        readonly modeBits: int,
        private readonly numBitsCharCount: [int, int, int],
    ) {}

    numCharCountBits(ver: int): int {
        return this.numBitsCharCount[Math.floor((ver + 7) / 17)]!;
    }
}

const ALPHANUMERIC_CHARSET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ $%*+-./:';

function appendBits(val: int, len: int, bb: bit[]): void {
    if (len < 0 || len > 31 || val >>> len !== 0) throw new RangeError('Value out of range');
    for (let i = len - 1; i >= 0; i--) bb.push((val >>> i) & 1);
}

function getBit(x: int, i: int): boolean {
    return ((x >>> i) & 1) !== 0;
}

class QrSegment {
    constructor(
        readonly mode: Mode,
        readonly numChars: int,
        readonly bitData: bit[],
    ) {}

    static makeBytes(data: Readonly<byte[]>): QrSegment {
        const bb: bit[] = [];
        for (const b of data) appendBits(b, 8, bb);
        return new QrSegment(Mode.BYTE, data.length, bb);
    }

    static makeNumeric(digits: string): QrSegment {
        const bb: bit[] = [];
        for (let i = 0; i < digits.length; ) {
            const n = Math.min(digits.length - i, 3);
            appendBits(parseInt(digits.substring(i, i + n), 10), n * 3 + 1, bb);
            i += n;
        }
        return new QrSegment(Mode.NUMERIC, digits.length, bb);
    }

    static makeAlphanumeric(text: string): QrSegment {
        const bb: bit[] = [];
        let i: int;
        for (i = 0; i + 2 <= text.length; i += 2) {
            let temp = ALPHANUMERIC_CHARSET.indexOf(text.charAt(i)) * 45;
            temp += ALPHANUMERIC_CHARSET.indexOf(text.charAt(i + 1));
            appendBits(temp, 11, bb);
        }
        if (i < text.length) appendBits(ALPHANUMERIC_CHARSET.indexOf(text.charAt(i)), 6, bb);
        return new QrSegment(Mode.ALPHANUMERIC, text.length, bb);
    }

    /** The most efficient single segment for the text, as `makeSegments` picks it. */
    static makeSegments(text: string): QrSegment[] {
        if (text === '') return [];
        if (/^[0-9]*$/.test(text)) return [QrSegment.makeNumeric(text)];
        if (/^[A-Z0-9 $%*+.\/:-]*$/.test(text)) return [QrSegment.makeAlphanumeric(text)];
        return [QrSegment.makeBytes([...new TextEncoder().encode(text)])];
    }

    static getTotalBits(segs: Readonly<QrSegment[]>, version: int): number {
        let result = 0;
        for (const seg of segs) {
            const ccbits = seg.mode.numCharCountBits(version);
            if (seg.numChars >= 1 << ccbits) return Infinity;
            result += 4 + ccbits + seg.bitData.length;
        }
        return result;
    }
}

export class QrCode {
    static readonly MIN_VERSION = 1;
    static readonly MAX_VERSION = 40;

    /** Encode text at the smallest version that holds it, under the given ECC, choosing the mask. */
    static encodeText(text: string, ecl: Ecc): QrCode {
        return QrCode.encodeSegments(QrSegment.makeSegments(text), ecl);
    }

    private static encodeSegments(segs: Readonly<QrSegment[]>, ecl: Ecc, boostEcl = true): QrCode {
        let version: int;
        let dataUsedBits: int;
        for (version = QrCode.MIN_VERSION; ; version++) {
            const dataCapacityBits = QrCode.getNumDataCodewords(version, ecl) * 8;
            const usedBits = QrSegment.getTotalBits(segs, version);
            if (usedBits <= dataCapacityBits) {
                dataUsedBits = usedBits;
                break;
            }
            if (version >= QrCode.MAX_VERSION) throw new RangeError('Data too long');
        }

        // Increase the error correction level while the data still fits.
        for (const newEcl of [Ecc.MEDIUM, Ecc.QUARTILE, Ecc.HIGH]) {
            if (boostEcl && dataUsedBits <= QrCode.getNumDataCodewords(version, newEcl) * 8) ecl = newEcl;
        }

        const bb: bit[] = [];
        for (const seg of segs) {
            appendBits(seg.mode.modeBits, 4, bb);
            appendBits(seg.numChars, seg.mode.numCharCountBits(version), bb);
            for (const b of seg.bitData) bb.push(b);
        }

        // Terminator, pad to a byte, then alternating pad bytes to capacity.
        const dataCapacityBits = QrCode.getNumDataCodewords(version, ecl) * 8;
        appendBits(0, Math.min(4, dataCapacityBits - bb.length), bb);
        appendBits(0, (8 - (bb.length % 8)) % 8, bb);
        for (let padByte = 0xec; bb.length < dataCapacityBits; padByte ^= 0xec ^ 0x11) appendBits(padByte, 8, bb);

        const dataCodewords: byte[] = [];
        while (dataCodewords.length * 8 < bb.length) dataCodewords.push(0);
        bb.forEach((b, i) => (dataCodewords[i >>> 3]! |= b << (7 - (i & 7))));

        return new QrCode(version, ecl, dataCodewords, -1);
    }

    readonly size: int;
    readonly mask: int;
    private readonly modules: boolean[][] = [];
    private readonly isFunction: boolean[][] = [];

    private constructor(
        readonly version: int,
        readonly errorCorrectionLevel: Ecc,
        dataCodewords: Readonly<byte[]>,
        msk: int,
    ) {
        this.size = version * 4 + 17;
        const row: boolean[] = new Array(this.size).fill(false);
        for (let i = 0; i < this.size; i++) {
            this.modules.push(row.slice());
            this.isFunction.push(row.slice());
        }

        this.drawFunctionPatterns();
        const allCodewords = this.addEccAndInterleave(dataCodewords);
        this.drawCodewords(allCodewords);

        if (msk === -1) {
            let minPenalty = 1_000_000_000;
            for (let i = 0; i < 8; i++) {
                this.applyMask(i);
                this.drawFormatBits(i);
                const penalty = this.getPenaltyScore();
                if (penalty < minPenalty) {
                    msk = i;
                    minPenalty = penalty;
                }
                this.applyMask(i); // undoes the mask, since it is an XOR
            }
        }
        this.mask = msk;
        this.applyMask(msk);
        this.drawFormatBits(msk);
        this.isFunction.length = 0;
    }

    /** Dark (true) or light; anything outside the symbol is light. */
    getModule(x: int, y: int): boolean {
        return 0 <= x && x < this.size && 0 <= y && y < this.size && this.modules[y]![x]!;
    }

    private drawFunctionPatterns(): void {
        for (let i = 0; i < this.size; i++) {
            this.setFunctionModule(6, i, i % 2 === 0);
            this.setFunctionModule(i, 6, i % 2 === 0);
        }

        this.drawFinderPattern(3, 3);
        this.drawFinderPattern(this.size - 4, 3);
        this.drawFinderPattern(3, this.size - 4);

        const alignPatPos = this.getAlignmentPatternPositions();
        const numAlign = alignPatPos.length;
        for (let i = 0; i < numAlign; i++) {
            for (let j = 0; j < numAlign; j++) {
                // Not on the three finder corners.
                if (!((i === 0 && j === 0) || (i === 0 && j === numAlign - 1) || (i === numAlign - 1 && j === 0)))
                    this.drawAlignmentPattern(alignPatPos[i]!, alignPatPos[j]!);
            }
        }

        this.drawFormatBits(0); // a dummy mask, overwritten in the constructor
        this.drawVersion();
    }

    private drawFormatBits(mask: int): void {
        const data = (this.errorCorrectionLevel.formatBits << 3) | mask;
        let rem = data;
        for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
        const bits = ((data << 10) | rem) ^ 0x5412;

        for (let i = 0; i <= 5; i++) this.setFunctionModule(8, i, getBit(bits, i));
        this.setFunctionModule(8, 7, getBit(bits, 6));
        this.setFunctionModule(8, 8, getBit(bits, 7));
        this.setFunctionModule(7, 8, getBit(bits, 8));
        for (let i = 9; i < 15; i++) this.setFunctionModule(14 - i, 8, getBit(bits, i));

        for (let i = 0; i < 8; i++) this.setFunctionModule(this.size - 1 - i, 8, getBit(bits, i));
        for (let i = 8; i < 15; i++) this.setFunctionModule(8, this.size - 15 + i, getBit(bits, i));
        this.setFunctionModule(8, this.size - 8, true); // always dark
    }

    private drawVersion(): void {
        if (this.version < 7) return;
        let rem = this.version;
        for (let i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25);
        const bits = (this.version << 12) | rem;
        for (let i = 0; i < 18; i++) {
            const color = getBit(bits, i);
            const a = this.size - 11 + (i % 3);
            const b = Math.floor(i / 3);
            this.setFunctionModule(a, b, color);
            this.setFunctionModule(b, a, color);
        }
    }

    private drawFinderPattern(x: int, y: int): void {
        for (let dy = -4; dy <= 4; dy++) {
            for (let dx = -4; dx <= 4; dx++) {
                const dist = Math.max(Math.abs(dx), Math.abs(dy)); // Chebyshev norm
                const xx = x + dx;
                const yy = y + dy;
                if (0 <= xx && xx < this.size && 0 <= yy && yy < this.size)
                    this.setFunctionModule(xx, yy, dist !== 2 && dist !== 4);
            }
        }
    }

    private drawAlignmentPattern(x: int, y: int): void {
        for (let dy = -2; dy <= 2; dy++) {
            for (let dx = -2; dx <= 2; dx++)
                this.setFunctionModule(x + dx, y + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
        }
    }

    private setFunctionModule(x: int, y: int, isDark: boolean): void {
        this.modules[y]![x] = isDark;
        this.isFunction[y]![x] = true;
    }

    private addEccAndInterleave(data: Readonly<byte[]>): byte[] {
        const ver = this.version;
        const ecl = this.errorCorrectionLevel;
        if (data.length !== QrCode.getNumDataCodewords(ver, ecl)) throw new RangeError('Invalid argument');

        const numBlocks = NUM_ERROR_CORRECTION_BLOCKS[ecl.ordinal]![ver]!;
        const blockEccLen = ECC_CODEWORDS_PER_BLOCK[ecl.ordinal]![ver]!;
        const rawCodewords = Math.floor(QrCode.getNumRawDataModules(ver) / 8);
        const numShortBlocks = numBlocks - (rawCodewords % numBlocks);
        const shortBlockLen = Math.floor(rawCodewords / numBlocks);

        const blocks: byte[][] = [];
        const rsDiv = QrCode.reedSolomonComputeDivisor(blockEccLen);
        for (let i = 0, k = 0; i < numBlocks; i++) {
            const dat: byte[] = data.slice(k, k + shortBlockLen - blockEccLen + (i < numShortBlocks ? 0 : 1));
            k += dat.length;
            const ecc = QrCode.reedSolomonComputeRemainder(dat, rsDiv);
            if (i < numShortBlocks) dat.push(0);
            blocks.push(dat.concat(ecc));
        }

        const result: byte[] = [];
        for (let i = 0; i < blocks[0]!.length; i++) {
            blocks.forEach((block, j) => {
                // The padding byte of a short block is skipped.
                if (i !== shortBlockLen - blockEccLen || j >= numShortBlocks) result.push(block[i]!);
            });
        }
        return result;
    }

    private drawCodewords(data: Readonly<byte[]>): void {
        let i = 0;
        // The zigzag scan, two columns at a time from the right.
        for (let right = this.size - 1; right >= 1; right -= 2) {
            if (right === 6) right = 5;
            for (let vert = 0; vert < this.size; vert++) {
                for (let j = 0; j < 2; j++) {
                    const x = right - j;
                    const upward = ((right + 1) & 2) === 0;
                    const y = upward ? this.size - 1 - vert : vert;
                    if (!this.isFunction[y]![x] && i < data.length * 8) {
                        this.modules[y]![x] = getBit(data[i >>> 3]!, 7 - (i & 7));
                        i++;
                    }
                    // Remainder bits stay light, as the constructor left them.
                }
            }
        }
    }

    private applyMask(mask: int): void {
        for (let y = 0; y < this.size; y++) {
            for (let x = 0; x < this.size; x++) {
                let invert: boolean;
                switch (mask) {
                    case 0:
                        invert = (x + y) % 2 === 0;
                        break;
                    case 1:
                        invert = y % 2 === 0;
                        break;
                    case 2:
                        invert = x % 3 === 0;
                        break;
                    case 3:
                        invert = (x + y) % 3 === 0;
                        break;
                    case 4:
                        invert = (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0;
                        break;
                    case 5:
                        invert = ((x * y) % 2) + ((x * y) % 3) === 0;
                        break;
                    case 6:
                        invert = (((x * y) % 2) + ((x * y) % 3)) % 2 === 0;
                        break;
                    case 7:
                        invert = (((x + y) % 2) + ((x * y) % 3)) % 2 === 0;
                        break;
                    default:
                        throw new Error('Unreachable');
                }
                if (!this.isFunction[y]![x] && invert) this.modules[y]![x] = !this.modules[y]![x];
            }
        }
    }

    private getPenaltyScore(): int {
        let result = 0;
        const size = this.size;
        const m = this.modules;

        // Runs of one colour in a row, and finder-like patterns.
        for (let y = 0; y < size; y++) {
            let runColor = false;
            let runX = 0;
            const runHistory = [0, 0, 0, 0, 0, 0, 0];
            for (let x = 0; x < size; x++) {
                if (m[y]![x] === runColor) {
                    runX++;
                    if (runX === 5) result += PENALTY_N1;
                    else if (runX > 5) result++;
                } else {
                    this.finderPenaltyAddHistory(runX, runHistory);
                    if (!runColor) result += this.finderPenaltyCountPatterns(runHistory) * PENALTY_N3;
                    runColor = m[y]![x]!;
                    runX = 1;
                }
            }
            result += this.finderPenaltyTerminateAndCount(runColor, runX, runHistory) * PENALTY_N3;
        }
        // The same down each column.
        for (let x = 0; x < size; x++) {
            let runColor = false;
            let runY = 0;
            const runHistory = [0, 0, 0, 0, 0, 0, 0];
            for (let y = 0; y < size; y++) {
                if (m[y]![x] === runColor) {
                    runY++;
                    if (runY === 5) result += PENALTY_N1;
                    else if (runY > 5) result++;
                } else {
                    this.finderPenaltyAddHistory(runY, runHistory);
                    if (!runColor) result += this.finderPenaltyCountPatterns(runHistory) * PENALTY_N3;
                    runColor = m[y]![x]!;
                    runY = 1;
                }
            }
            result += this.finderPenaltyTerminateAndCount(runColor, runY, runHistory) * PENALTY_N3;
        }

        // 2x2 blocks of one colour.
        for (let y = 0; y < size - 1; y++) {
            for (let x = 0; x < size - 1; x++) {
                const color = m[y]![x];
                if (color === m[y]![x + 1] && color === m[y + 1]![x] && color === m[y + 1]![x + 1]) result += PENALTY_N2;
            }
        }

        // The balance of dark and light.
        let dark = 0;
        for (const row of m) dark = row.reduce((sum, color) => sum + (color ? 1 : 0), dark);
        const total = size * size;
        // The smallest k >= 0 with (45-5k)% <= dark/total <= (55+5k)%.
        const k = Math.ceil(Math.abs(dark * 20 - total * 10) / total) - 1;
        result += k * PENALTY_N4;
        return result;
    }

    private getAlignmentPatternPositions(): int[] {
        if (this.version === 1) return [];
        const numAlign = Math.floor(this.version / 7) + 2;
        const step = Math.floor((this.version * 8 + numAlign * 3 + 5) / (numAlign * 4 - 4)) * 2;
        const result: int[] = [6];
        for (let pos = this.size - 7; result.length < numAlign; pos -= step) result.splice(1, 0, pos);
        return result;
    }

    private static getNumRawDataModules(ver: int): int {
        let result = (16 * ver + 128) * ver + 64;
        if (ver >= 2) {
            const numAlign = Math.floor(ver / 7) + 2;
            result -= (25 * numAlign - 10) * numAlign - 55;
            if (ver >= 7) result -= 36;
        }
        return result;
    }

    private static getNumDataCodewords(ver: int, ecl: Ecc): int {
        return (
            Math.floor(QrCode.getNumRawDataModules(ver) / 8) -
            ECC_CODEWORDS_PER_BLOCK[ecl.ordinal]![ver]! * NUM_ERROR_CORRECTION_BLOCKS[ecl.ordinal]![ver]!
        );
    }

    private static reedSolomonComputeDivisor(degree: int): byte[] {
        // Coefficients from highest to lowest power, less the leading 1.
        const result: byte[] = [];
        for (let i = 0; i < degree - 1; i++) result.push(0);
        result.push(1);
        // (x - r^0)(x - r^1)...(x - r^{degree-1}), r = 0x02 in GF(2^8/0x11D).
        let root = 1;
        for (let i = 0; i < degree; i++) {
            for (let j = 0; j < result.length; j++) {
                result[j] = QrCode.reedSolomonMultiply(result[j]!, root);
                if (j + 1 < result.length) result[j]! ^= result[j + 1]!;
            }
            root = QrCode.reedSolomonMultiply(root, 0x02);
        }
        return result;
    }

    private static reedSolomonComputeRemainder(data: Readonly<byte[]>, divisor: Readonly<byte[]>): byte[] {
        const result: byte[] = divisor.map(() => 0);
        for (const b of data) {
            const factor = b ^ (result.shift() as byte);
            result.push(0);
            divisor.forEach((coef, i) => (result[i]! ^= QrCode.reedSolomonMultiply(coef, factor)));
        }
        return result;
    }

    private static reedSolomonMultiply(x: byte, y: byte): byte {
        // Russian peasant multiplication.
        let z = 0;
        for (let i = 7; i >= 0; i--) {
            z = (z << 1) ^ ((z >>> 7) * 0x11d);
            z ^= ((y >>> i) & 1) * x;
        }
        return z;
    }

    private finderPenaltyCountPatterns(runHistory: Readonly<int[]>): int {
        const n = runHistory[1]!;
        const core =
            n > 0 && runHistory[2] === n && runHistory[3] === n * 3 && runHistory[4] === n && runHistory[5] === n;
        return (
            (core && runHistory[0]! >= n * 4 && runHistory[6]! >= n ? 1 : 0) +
            (core && runHistory[6]! >= n * 4 && runHistory[0]! >= n ? 1 : 0)
        );
    }

    private finderPenaltyTerminateAndCount(currentRunColor: boolean, currentRunLength: int, runHistory: int[]): int {
        if (currentRunColor) {
            this.finderPenaltyAddHistory(currentRunLength, runHistory);
            currentRunLength = 0;
        }
        currentRunLength += this.size; // the light border after the last run
        this.finderPenaltyAddHistory(currentRunLength, runHistory);
        return this.finderPenaltyCountPatterns(runHistory);
    }

    private finderPenaltyAddHistory(currentRunLength: int, runHistory: int[]): void {
        if (runHistory[0] === 0) currentRunLength += this.size; // the light border before the first run
        runHistory.pop();
        runHistory.unshift(currentRunLength);
    }
}

const PENALTY_N1 = 3;
const PENALTY_N2 = 3;
const PENALTY_N3 = 40;
const PENALTY_N4 = 10;

// prettier-ignore
const ECC_CODEWORDS_PER_BLOCK: int[][] = [
    // Version: (index 0 is padding, set to an illegal value)
    //0,  1,  2,  3,  4,  5,  6,  7,  8,  9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 37, 38, 39, 40    Error correction level
    [-1,  7, 10, 15, 20, 26, 18, 20, 24, 30, 18, 20, 24, 26, 30, 22, 24, 28, 30, 28, 28, 28, 28, 30, 30, 26, 28, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30],  // Low
    [-1, 10, 16, 26, 18, 24, 16, 18, 22, 22, 26, 30, 22, 22, 24, 24, 28, 28, 26, 26, 26, 26, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28],  // Medium
    [-1, 13, 22, 18, 26, 18, 24, 18, 22, 20, 24, 28, 26, 24, 20, 30, 24, 28, 28, 26, 30, 28, 30, 30, 30, 30, 28, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30],  // Quartile
    [-1, 17, 28, 22, 16, 22, 28, 26, 26, 24, 28, 24, 28, 22, 24, 24, 30, 28, 28, 26, 28, 30, 24, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30],  // High
];

// prettier-ignore
const NUM_ERROR_CORRECTION_BLOCKS: int[][] = [
    // Version: (index 0 is padding, set to an illegal value)
    //0, 1, 2, 3, 4, 5, 6, 7, 8, 9,10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 37, 38, 39, 40    Error correction level
    [-1, 1, 1, 1, 1, 1, 2, 2, 2, 2, 4,  4,  4,  4,  4,  6,  6,  6,  6,  7,  8,  8,  9,  9, 10, 12, 12, 12, 13, 14, 15, 16, 17, 18, 19, 19, 20, 21, 22, 24, 25],  // Low
    [-1, 1, 1, 1, 2, 2, 4, 4, 4, 5, 5,  5,  8,  9,  9, 10, 10, 11, 13, 14, 16, 17, 17, 18, 20, 21, 23, 25, 26, 28, 29, 31, 33, 35, 37, 38, 40, 43, 45, 47, 49],  // Medium
    [-1, 1, 1, 2, 2, 4, 4, 6, 6, 8, 8,  8, 10, 12, 16, 12, 17, 16, 18, 21, 20, 23, 23, 25, 27, 29, 34, 34, 35, 38, 40, 43, 45, 48, 51, 53, 56, 59, 62, 65, 68],  // Quartile
    [-1, 1, 1, 2, 4, 4, 4, 5, 6, 8, 8, 11, 11, 16, 16, 18, 16, 19, 21, 25, 25, 25, 34, 30, 32, 35, 37, 40, 42, 45, 48, 51, 54, 57, 60, 63, 66, 70, 74, 77, 81],  // High
];
