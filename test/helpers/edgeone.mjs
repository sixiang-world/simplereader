// Local fixture for the documented exact-path and single-wildcard syntax.
// This does not model EdgeOne's CDN, console rules or response header precedence.
export function matchingRules(config, pathname) {
    return config.headers.filter(({ source }) => {
        const [prefix, suffix] = source.split('*');
        return suffix === undefined ? prefix === pathname :
            pathname.length >= prefix.length + suffix.length && pathname.startsWith(prefix) && pathname.endsWith(suffix);
    });
}
