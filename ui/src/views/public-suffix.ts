/*
 * A compact public-suffix list: the multi-label suffixes of the Public
 * Suffix List's ICANN section under which people register names (co.uk,
 * com.au, co.jp ...), for the address tag (address-tag.ts) to keep a
 * stranger's REGISTRABLE domain whole: security@another.im.login-verify.co.uk
 * is drawn "…login-verify.co.uk", never "…co.uk". Embedded, no fetch.
 *
 * Not the whole list (that is some 10,000 rules, most of them a country's
 * cities or a hosting company's subdomains): the second levels in common
 * use of the country domains that have them, and the countries where every
 * second level is a suffix. Anything not here falls under the list's
 * default rule, its last label alone the suffix (another.im, evil.example),
 * so a missing entry draws one label less, never a wrong domain.
 */

/** Second-level suffixes by top-level domain: "uk" with "co" is co.uk. */
const SECOND: Record<string, string> = {
    ae: 'ac co gov mil net org sch',
    ar: 'com edu gob gov int mil net org tur',
    at: 'ac co gv or',
    au: 'asn com csiro edu gov id net org',
    bh: 'com edu gov net org',
    bo: 'com edu gob int mil net org tv',
    br: 'adm adv agr am arq art ato b bio blog bmd cim cng cnt com coop ecn edu eng esp etc eti far flog fm fnd fot fst g12 ggf gov imb ind inf jor jus lel mat med mil mus net nom not ntr odo org ppg pro psc psi qsl rec slg srv tmp trd tur tv vet vlog wiki zlg',
    bz: 'com edu gov net org',
    cl: 'co gob gov mil',
    cn: 'ac com edu gov mil net org ah bj cq fj gd gs gx gz ha hb he hi hk hl hn jl js jx ln mo nm nx qh sc sd sh sn sx tj tw xj xz yn zj',
    co: 'arts com edu firm gov info int mil net nom org rec web',
    cr: 'ac co ed fi go or sa',
    cy: 'ac biz com ekloges gov ltd mil net org press pro tm',
    do: 'art com edu gob gov mil net org sld web',
    ec: 'com edu fin gob gov info k12 med mil net org pro',
    eg: 'com edu eun gov mil name net org sci',
    es: 'com edu gob nom org',
    et: 'biz com edu gov info name net org',
    fj: 'ac biz com gov info mil name net org pro',
    ge: 'com edu gov mil net org pvt',
    gh: 'com edu gov mil org',
    gr: 'com edu gov net org',
    gt: 'com edu gob ind mil net org',
    hk: 'com edu gov idv net org',
    hu: 'co info org priv sport tm 2000 agrar bolt casino city erotica erotika film forum games hotel ingatlan jogasz konyvelo lakas media news reklam sex shop suli szex tozsde utazas video',
    id: 'ac biz co desa go mil my net or ponpes sch web',
    il: 'ac co gov idf k12 muni net org',
    in: 'ac co edu firm gen gov ind int mil net nic org res',
    iq: 'com edu gov mil net org',
    ir: 'ac co gov id net org sch',
    jo: 'com edu gov mil name net org sch',
    jp: 'ac ad co ed go gr lg ne or',
    ke: 'ac co go info me mobi ne or sc',
    kr: 'ac co es go hs kg mil ms ne or pe re sc',
    kw: 'com edu emb gov ind net org',
    kz: 'com edu gov mil net org',
    lb: 'com edu gov net org',
    lk: 'ac assn com edu gov grp hotel int ltd net ngo org sch soc web',
    ly: 'com edu gov id med net org plc sch',
    ma: 'ac co gov net org press',
    mt: 'com edu net org',
    mx: 'com edu gob net org',
    my: 'biz com edu gov mil name net org',
    mz: 'ac adv co edu gov mil net org',
    na: 'co com org',
    ng: 'com edu gov i mil mobi name net org sch',
    ni: 'ac biz co com edu gob in info int mil net nom org web',
    nz: 'ac co cri geek gen govt health iwi kiwi maori mil net org parliament school',
    om: 'co com edu gov med museum net org pro',
    pa: 'abo ac com edu gob ing med net nom org sld',
    pe: 'com edu gob mil net nom org',
    ph: 'com edu gov i mil net ngo org',
    pk: 'biz com edu fam gob gok gon gop gos gov info net org web',
    pl: 'com net org aid agro atm auto biz edu gmina gov gsm info mail miasta media mil nieruchomosci nom pc powiat priv realestate rel sex shop sklep sos szkola targi tm tourism travel turystyka waw',
    pr: 'ac biz com edu est gov info isla name net org pro prof',
    pt: 'com edu gov int net nome org publ',
    py: 'com coop edu gov mil net org',
    qa: 'com edu gov mil name net org sch',
    ro: 'arts com firm info nom nt org rec store tm www',
    rs: 'ac co edu gov in org',
    ru: 'ac edu gov int mil test',
    sa: 'com edu gov med net org pub sch',
    sb: 'com edu gov net org',
    sg: 'com edu gov net org per',
    sv: 'com edu gob org red',
    sy: 'com edu gov mil net org',
    th: 'ac co go in mi net or',
    tn: 'com ens fin gov ind info intl mincom nat net org perso tourism',
    tr: 'av bbs bel biz com dr edu gen gov info k12 kep mil name net org pol tel tsk tv web',
    tt: 'biz co com edu gov info mil name net org pro',
    tw: 'club com ebiz edu game gov idv mil net org',
    tz: 'ac co go hotel info me mil mobi ne or sc tv',
    ua: 'com edu gov in net org',
    ug: 'ac co com go ne or org sc',
    uk: 'ac co gov ltd me net nhs org plc police sch',
    uy: 'com edu gub mil net org',
    ve: 'arts bib co com e12 edu firm gob gov info int mil net nom org rar rec store tec web',
    vn: 'ac ai biz com edu gov health id info int io name net org pro',
    za: 'ac agric alt co edu gov grondar law mil net ngo nic nis nom org school tm web',
    zm: 'ac biz co com edu gov info mil net org sch',
    zw: 'ac co gov mil org',
};

/** Top-level domains every second level of which is a suffix (the list's `*.bd` and the like). */
const EVERY_SECOND = new Set(['bd', 'ck', 'er', 'fk', 'jm', 'kh', 'mm', 'np', 'pg']);

const second = new Map(Object.entries(SECOND).map(([tld, labels]) => [tld, new Set(labels.split(' '))]));

/** How many labels the public suffix of `domain` has: 1 by the default rule, 2 for co.uk and its like. */
export function suffixLabels(domain: string): number {
    const labels = domain.toLowerCase().replace(/\.$/, '').split('.');
    if (labels.length < 2) return 1;
    const tld = labels[labels.length - 1]!;
    if (EVERY_SECOND.has(tld)) return 2;
    return second.get(tld)?.has(labels[labels.length - 2]!) ? 2 : 1;
}

/**
 * Where the registrable domain (its public suffix and one label more:
 * "login-verify.co.uk", "evil.example") starts in `domain`, as an offset; 0
 * when the domain is no longer than that (or is a suffix itself).
 */
export function registrableStart(domain: string): number {
    const n = suffixLabels(domain) + 1;
    let i = domain.length;
    for (let k = 0; k < n; k++) {
        i = domain.lastIndexOf('.', i - 1);
        if (i <= 0) return 0;
    }
    return i + 1;
}
