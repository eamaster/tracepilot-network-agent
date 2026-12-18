const paths = {
    globe: 'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M2 12h20M12 2c6 5 6 15 0 20-6-5-6-15 0-20Z',
    pulse: 'M2 12h5l3-8 4 16 3-8h5',
    route: 'M8 6H6a3 3 0 0 0 0 6h12a3 3 0 0 1 0 6h-2M8 6a3 3 0 1 0 6 0 3 3 0 1 0-6 0M10 18a3 3 0 1 0 6 0 3 3 0 1 0-6 0',
    network: 'M9 3h6v5H9zM3 16h6v5H3zm12 0h6v5h-6zM6 16v-4h12v4m-6-8v4',
    server: 'M3 4h18v6H3zm0 10h18v6H3zM7 7h1m-1 10h1',
    arrow: 'M4 12h16m-6-6 6 6-6 6',
    chevron: 'm9 6 6 6-6 6',
    plus: 'M12 5v14M5 12h14',
    close: 'm6 6 12 12m0-12L6 18',
    attach: 'm20 11-8.6 8.6a6 6 0 0 1-8.5-8.5l8.6-8.6a4 4 0 0 1 5.7 5.7l-8.6 8.6a2 2 0 0 1-2.8-2.8l7.9-7.9',
    install: 'M13 4H4a2 2 0 0 0-2 2v11h20V9M7 21h10m-5-4v4m6-19v8m-4-4h8',
    download: 'M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4',
    spark: 'M11 3c1 7 2 8 9 9-7 1-8 2-9 9-1-7-2-8-9-9 7-1 8-2 9-9ZM19 2v5m-2.5-2.5h5',
    check: 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0m-13 0 3 3 5-6',
    alert: 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0m-9-4v5m0 3v.1',
    tune: 'M3 7h5m4 0h9M3 17h9m4 0h5M8 4v6m8 4v6',
    send: 'M12 20V4m-7 7 7-7 7 7',
    refresh: 'M20 10a8.2 8.2 0 1 0 0 5M20 4v6h-6',
    clock: 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0m-9-5v5l4 2',
};
export type SymbolName = keyof typeof paths;
export function Icon({ name, size = 19 }: { name: SymbolName; size?: number }) {
    return (
        <svg
            aria-hidden="true"
            width={size}
            height={size}
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinecap="round"
            strokeLinejoin="round"
        >
            <path d={paths[name]} />
        </svg>
    );
}
