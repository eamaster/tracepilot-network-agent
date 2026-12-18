// Decorative geometry only. No geographic measurements are implied.
const rings = Array.from({ length: 11 }, (_, i) => (i - 5) / 6);
const nodes = [
    [73, 159],
    [169, 81],
    [260, 122],
    [367, 58],
    [430, 155],
    [325, 188],
    [195, 203],
];
export function NetworkGlobe() {
    return (
        <svg className="globe" viewBox="0 0 490 244" fill="none" aria-hidden="true">
            <defs>
                <radialGradient id="sea" cx=".32" cy=".27" r=".7">
                    <stop stopColor="#275ba2" stopOpacity=".52" />
                    <stop offset="1" stopColor="#0b1f3d" stopOpacity=".25" />
                </radialGradient>
                <linearGradient id="route">
                    <stop stopColor="#467dff" />
                    <stop offset="1" stopColor="#73f5d4" />
                </linearGradient>
                <pattern id="dots" width="17" height="17" patternUnits="userSpaceOnUse">
                    <circle cx="1" cy="1" r="1" fill="#5293ed" opacity=".42" />
                </pattern>
            </defs>
            <path d="M0 0h490v244H0z" fill="url(#dots)" />
            <g transform="translate(267 136) rotate(-18)" stroke="#538bde" strokeOpacity=".32">
                <circle r="124" fill="url(#sea)" />
                {rings.map((t) => (
                    <g key={t}>
                        <ellipse
                            cy={t * 121}
                            rx={124 * Math.sqrt(1 - t * t)}
                            ry={23 * Math.sqrt(1 - t * t)}
                        />
                        {t > 0 && <ellipse rx={124 * t} ry="124" />}
                    </g>
                ))}
                <ellipse rx="210" ry="57" strokeOpacity=".53" strokeDasharray="3 6" />
            </g>
            <g stroke="url(#route)">
                <path
                    d="M73 159Q140 11 260 122T430 155M73 159Q256 278 367 58M169 81Q257 7 367 58M195 203Q229 119 325 188"
                    opacity=".64"
                />
                <path d="M73 159Q107 93 169 81T260 122Q284 66 367 58" strokeWidth="2.6" />
            </g>
            {nodes.map(([x, y], i) => (
                <g
                    key={x}
                    transform={'translate(' + x + ' ' + y + ')'}
                    fill={i === 3 ? '#71f5d2' : '#83b9ff'}
                >
                    <circle r={i === 3 ? 23 : 13} opacity=".13" />
                    <circle r={i === 3 ? 13 : 8} opacity=".26" />
                    <circle r={i === 3 ? 6 : 4} stroke="#e6fdff" strokeWidth="1.4" />
                </g>
            ))}
        </svg>
    );
}
