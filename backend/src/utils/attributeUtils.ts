import { db } from '../db';
import { categories, products } from '../db/schema';
import { and, eq } from 'drizzle-orm';

const preservedUnits = new Set([
    'mm', 'cm', 'm', 'km', 'hz', 'khz', 'mhz', 'ghz', 
    'db', 'w', 'v', 'mah', 'gb', 'tb', 'mb', 'kb', 
    'fps', 'ms', 'oz', 'lbs', 'in'
]);

const preservedAcronyms: Record<string, string> = {
    'usb': 'USB',
    'usb-c': 'USB-C',
    'usb-a': 'USB-A',
    'anc': 'ANC',
    'rgb': 'RGB',
    'oled': 'OLED',
    'led': 'LED',
    'qled': 'QLED',
    'lcd': 'LCD',
    'ips': 'IPS',
    'hd': 'HD',
    'fhd': 'FHD',
    'uhd': 'UHD',
    '4k': '4K',
    '8k': '8K',
    'bluetooth': 'Bluetooth',
    'wi-fi': 'Wi-Fi',
    'wifi': 'Wi-Fi',
    'ios': 'iOS',
    'macos': 'macOS',
    'ssd': 'SSD',
    'hdd': 'HDD',
    'ram': 'RAM',
    'cpu': 'CPU',
    'gpu': 'GPU'
};

/**
 * Counts uppercase characters at word boundaries (start of word, after spaces, hyphens, slashes).
 */
export function countWordCapitals(str: string): number {
    return (str.match(/(^|[\s\-\/])[A-Z]/g) || []).length;
}

/**
 * Converts a string into hyphen- and delimiter-aware Smart Title Case.
 * Examples:
 * - 'apple' -> 'Apple'
 * - 'over-ear' -> 'Over-Ear'
 * - 'Over-ear' -> 'Over-Ear'
 * - 'in-ear' -> 'In-Ear'
 * - 'true wireless' -> 'True Wireless'
 * - 'bluetooth 5.0' -> 'Bluetooth 5.0'
 * - 'usb-c' -> 'USB-C'
 * - '40mm' -> '40mm'
 */
export function toSmartTitleCase(str: string): string {
    if (!str || typeof str !== 'string') return '';
    const trimmed = str.trim();
    if (!trimmed) return '';

    const fullLower = trimmed.toLowerCase();
    if (preservedAcronyms[fullLower]) {
        return preservedAcronyms[fullLower];
    }

    // Split into segments by whitespace while preserving delimiters
    return trimmed.split(/(\s+)/).map(segment => {
        if (/^\s+$/.test(segment)) return segment;

        const segLower = segment.toLowerCase();
        if (preservedAcronyms[segLower]) {
            return preservedAcronyms[segLower];
        }

        // Check if segment is a number with unit, e.g. 40mm, 50mm, 1.5m, 120hz
        const unitMatch = segment.match(/^(\d+(?:\.\d+)?)([a-zA-Z]+)$/);
        if (unitMatch && unitMatch[1] && unitMatch[2]) {
            const num = unitMatch[1];
            const unit = unitMatch[2].toLowerCase();
            if (preservedUnits.has(unit)) {
                return num + unit;
            }
        }

        // Split by hyphens or slashes while preserving delimiter
        return segment.split(/([-\/])/).map(sub => {
            if (sub === '-' || sub === '/') return sub;
            const subLower = sub.toLowerCase();
            if (preservedAcronyms[subLower]) {
                return preservedAcronyms[subLower];
            }
            return sub.charAt(0).toUpperCase() + sub.slice(1).toLowerCase();
        }).join('');
    }).join('');
}

/**
 * Canonicalizes raw product attributes before saving to database.
 * Cross-references category attributeTemplate and existing category products,
 * falling back to hyphen-aware Title Case.
 */
export async function canonicalizeProductAttributes(
    rawAttributes: any, 
    categoryId?: string | null,
    queryDb: Pick<typeof db, 'select'> = db
): Promise<Record<string, string[]> | null> {
    if (!rawAttributes || typeof rawAttributes !== 'object') {
        return null;
    }

    const templateKeyMap = new Map<string, string>();
    const existingKeyMap = new Map<string, string>();
    const existingValMap = new Map<string, Map<string, string>>(); // lowerKey -> Map<lowerVal, canonicalVal>

    // 1. Fetch category template keys if categoryId is provided
    if (categoryId) {
        try {
            const catRes = await queryDb.select({ attributeTemplate: categories.attributeTemplate })
                .from(categories)
                .where(eq(categories.id, categoryId))
                .limit(1);

            const firstCat = catRes[0];
            if (firstCat && Array.isArray(firstCat.attributeTemplate)) {
                firstCat.attributeTemplate.forEach((k: any) => {
                    if (typeof k === 'string' && k.trim()) {
                        const cleanKey = toSmartTitleCase(k.trim());
                        templateKeyMap.set(k.trim().toLowerCase(), cleanKey);
                    }
                });
            }

            // Fetch existing active category products to build canonical key/value dictionaries
            const catProducts = await queryDb.select({ attributes: products.attributes })
                .from(products)
                .where(and(eq(products.categoryId, categoryId), eq(products.isActive, true)))
                .limit(100);

            catProducts.forEach(p => {
                if (p.attributes && typeof p.attributes === 'object') {
                    Object.entries(p.attributes).forEach(([k, v]) => {
                        const cleanKey = String(k).trim();
                        if (!cleanKey) return;
                        const lowerK = cleanKey.toLowerCase();

                        if (!existingKeyMap.has(lowerK)) {
                            existingKeyMap.set(lowerK, cleanKey);
                        }

                        if (!existingValMap.has(lowerK)) {
                            existingValMap.set(lowerK, new Map<string, string>());
                        }
                        const vMap = existingValMap.get(lowerK)!;

                        const valList = Array.isArray(v) ? v : [v];
                        valList.forEach(item => {
                            if (item != null) {
                                const cleanVal = String(item).trim();
                                if (cleanVal) {
                                    const lowerV = cleanVal.toLowerCase();
                                    const currentBest = vMap.get(lowerV);
                                    if (!currentBest || countWordCapitals(cleanVal) > countWordCapitals(currentBest)) {
                                        vMap.set(lowerV, cleanVal);
                                    }
                                }
                            }
                        });
                    });
                }
            });
        } catch (err) {
            console.error('Error fetching category attribute references:', err);
        }
    }

    const result: Record<string, string[]> = {};

    for (const [rawKey, rawVal] of Object.entries(rawAttributes)) {
        const trimmedKey = String(rawKey).trim();
        if (!trimmedKey) continue;

        const lowerKey = trimmedKey.toLowerCase();

        // Determine canonical key
        let canonicalKey = templateKeyMap.get(lowerKey) || existingKeyMap.get(lowerKey);
        if (!canonicalKey) {
            canonicalKey = toSmartTitleCase(trimmedKey);
        }

        const rawList = Array.isArray(rawVal) ? rawVal : [rawVal];
        const canonicalVals: string[] = [];

        const categoryValLookup = existingValMap.get(lowerKey);

        for (const item of rawList) {
            if (item == null) continue;
            const strVal = String(item).trim();
            if (!strVal) continue;

            const lowerVal = strVal.toLowerCase();

            // Match against existing category canonical value
            let canonicalVal = categoryValLookup ? categoryValLookup.get(lowerVal) : undefined;

            // If not found in existing category values, apply Smart Title Case
            if (!canonicalVal) {
                canonicalVal = toSmartTitleCase(strVal);
            } else {
                // If existing canonical value has fewer capitalizations than idealSmartCase, boost to ideal
                const ideal = toSmartTitleCase(lowerVal);
                if (countWordCapitals(ideal) > countWordCapitals(canonicalVal)) {
                    canonicalVal = ideal;
                }
            }

            if (canonicalVal && !canonicalVals.includes(canonicalVal)) {
                canonicalVals.push(canonicalVal);
            }
        }

        if (canonicalVals.length > 0) {
            result[canonicalKey] = canonicalVals;
        }
    }

    return Object.keys(result).length > 0 ? result : null;
}

export interface SqlAttributeFacetRow {
    attrKey: string;
    attrVal: string;
    count: number;
}

type FacetKeyGroup = {
    keyVariants: Map<string, number>;
    values: Map<string, Map<string, number>>; // normVal -> Map<casingVariant, count>
};

/**
 * Shared finalizer turning grouped `(key, value)` frequency maps into canonically-cased
 * search facets. Used by both SQL-aggregated facet tuples and legacy raw product rows.
 */
function finalizeCanonicalFacets(
    keyGroups: Map<string, FacetKeyGroup>,
    categoryTemplates?: (string[] | null | undefined)[]
): Record<string, string[]> {
    const templateKeyMap = new Map<string, string>();
    if (categoryTemplates && Array.isArray(categoryTemplates)) {
        categoryTemplates.forEach(template => {
            if (Array.isArray(template)) {
                template.forEach(k => {
                    if (typeof k === 'string' && k.trim()) {
                        const cleanKey = toSmartTitleCase(k.trim());
                        templateKeyMap.set(k.trim().toLowerCase(), cleanKey);
                    }
                });
            }
        });
    }

    const facets: Record<string, string[]> = {};

    for (const [normKey, { keyVariants, values }] of keyGroups.entries()) {
        let canonicalKey = templateKeyMap.get(normKey);
        if (!canonicalKey) {
            let bestKey = '';
            let bestKeyScore = -Infinity;
            for (const [variant, count] of keyVariants.entries()) {
                const smart = toSmartTitleCase(variant);
                const score = count * 10 + (variant === smart ? 50 : 0);
                if (score > bestKeyScore) {
                    bestKeyScore = score;
                    bestKey = variant;
                }
            }
            canonicalKey = bestKey || toSmartTitleCase(normKey);
        }

        const canonicalValues: string[] = [];

        for (const [normVal, casingMap] of values.entries()) {
            const idealSmartCase = toSmartTitleCase(normVal);

            let bestVal = '';
            let bestScore = -Infinity;

            for (const [variant, count] of casingMap.entries()) {
                let score = count * 10;
                if (variant === idealSmartCase) {
                    score += 1000;
                } else {
                    const upperStarts = countWordCapitals(variant);
                    score += upperStarts * 20;
                }

                if (score > bestScore) {
                    bestScore = score;
                    bestVal = variant;
                }
            }

            if (!bestVal || countWordCapitals(idealSmartCase) > countWordCapitals(bestVal) || bestVal.toLowerCase() === bestVal) {
                bestVal = idealSmartCase;
            }

            if (bestVal && !canonicalValues.includes(bestVal)) {
                canonicalValues.push(bestVal);
            }
        }

        canonicalValues.sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }));
        facets[canonicalKey] = canonicalValues;
    }

    return facets;
}

/**
 * Computes canonical search facets from PostgreSQL-aggregated `(attrKey, attrVal, count)`
 * tuples (H1) — avoids transferring full product JSONB payloads into Node.js RAM.
 */
export function computeCanonicalFacetsFromAggregates(
    aggregateRows: SqlAttributeFacetRow[],
    categoryTemplates?: (string[] | null | undefined)[]
): Record<string, string[]> {
    const keyGroups = new Map<string, FacetKeyGroup>();

    for (const row of aggregateRows) {
        const trimmedKey = String(row.attrKey ?? '').trim();
        const trimmedVal = String(row.attrVal ?? '').trim();
        const weight = Math.max(1, Number(row.count) || 1);
        if (!trimmedKey || !trimmedVal) continue;

        const normKey = trimmedKey.toLowerCase();
        if (!keyGroups.has(normKey)) {
            keyGroups.set(normKey, {
                keyVariants: new Map<string, number>(),
                values: new Map<string, Map<string, number>>()
            });
        }

        const group = keyGroups.get(normKey)!;
        group.keyVariants.set(trimmedKey, (group.keyVariants.get(trimmedKey) || 0) + weight);

        const normVal = trimmedVal.toLowerCase();
        if (!group.values.has(normVal)) {
            group.values.set(normVal, new Map<string, number>());
        }
        const valCasingMap = group.values.get(normVal)!;
        valCasingMap.set(trimmedVal, (valCasingMap.get(trimmedVal) || 0) + weight);
    }

    return finalizeCanonicalFacets(keyGroups, categoryTemplates);
}

/**
 * Computes canonical search facets from raw product rows (kept for backwards compatibility).
 * Prevents typos or lower-frequency variations from replacing established canonical casings.
 */
export function computeCanonicalFacets(
    facetRows: any[], 
    categoryTemplates?: (string[] | null | undefined)[]
): Record<string, string[]> {
    const keyGroups = new Map<string, FacetKeyGroup>();

    facetRows.forEach(row => {
        if (!row.attributes || typeof row.attributes !== 'object') return;

        Object.entries(row.attributes).forEach(([rawKey, val]) => {
            const trimmedKey = String(rawKey).trim();
            if (!trimmedKey) return;

            const normKey = trimmedKey.toLowerCase();
            if (!keyGroups.has(normKey)) {
                keyGroups.set(normKey, {
                    keyVariants: new Map<string, number>(),
                    values: new Map<string, Map<string, number>>()
                });
            }

            const group = keyGroups.get(normKey)!;
            group.keyVariants.set(trimmedKey, (group.keyVariants.get(trimmedKey) || 0) + 1);

            const vals = Array.isArray(val) ? val : [val];
            vals.forEach(v => {
                if (v == null) return;
                const trimmedVal = String(v).trim();
                if (!trimmedVal) return;

                const normVal = trimmedVal.toLowerCase();
                if (!group.values.has(normVal)) {
                    group.values.set(normVal, new Map<string, number>());
                }
                const valCasingMap = group.values.get(normVal)!;
                valCasingMap.set(trimmedVal, (valCasingMap.get(trimmedVal) || 0) + 1);
            });
        });
    });

    return finalizeCanonicalFacets(keyGroups, categoryTemplates);
}
