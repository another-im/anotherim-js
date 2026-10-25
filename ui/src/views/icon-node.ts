/**
 * One icon as Lucide ships it (`icon-nodes.json`): its SVG elements on the
 * 24x24 grid, each a tag and its geometry. No styling, but for the dots
 * Lucide fills (a palette's paint wells) and the body of our filled padlock
 * (icons-extra.ts `secretChat`): views/icon.ts gives every one the same
 * stroke.
 */
export type IconElement =
    | ['path', { d: string }]
    | ['circle', { cx: string; cy: string; r: string; fill?: string }]
    | ['ellipse', { cx: string; cy: string; rx: string; ry: string }]
    | ['line', { x1: string; y1: string; x2: string; y2: string }]
    | ['rect', { x: string; y: string; width: string; height: string; rx?: string; ry?: string; fill?: string }]
    | ['polyline', { points: string }]
    | ['polygon', { points: string }];

export type IconNode = readonly IconElement[];
