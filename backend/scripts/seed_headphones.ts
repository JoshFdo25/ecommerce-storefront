import { db } from '../src/db';
import { products, categories } from '../src/db/schema';
import { eq } from 'drizzle-orm';
import * as crypto from 'crypto';

async function seed() {
    let cat = await db.select().from(categories).where(eq(categories.name, 'Headphones')).limit(1);
    let categoryId = '';

    if (cat.length === 0) {
        const res = await db.insert(categories).values({
            name: 'Headphones',
            slug: 'headphones'
        }).returning();
        categoryId = res[0].id;
    } else {
        categoryId = cat[0].id;
    }

    const brands = ['Sony', 'Bose', 'Sennheiser', 'Jabra', 'Baseus', 'Anker', 'Apple', 'Beats'];
    const types = ['Over-Ear', 'In-Ear', 'On-Ear', 'True Wireless'];
    const colors = ['Black', 'White', 'Silver', 'Blue', 'Red'];

    const newProducts = [];

    for (let i = 1; i <= 60; i++) {
        const brand = brands[Math.floor(Math.random() * brands.length)];
        const type = types[Math.floor(Math.random() * types.length)];
        const color = colors[Math.floor(Math.random() * colors.length)];
        const name = `${brand} Pro ${type} ${crypto.randomBytes(2).toString('hex')} Headphone`;

        newProducts.push({
            categoryId,
            name,
            slug: name.toLowerCase().replace(/ /g, '-').replace(/[^a-z0-9-]/g, ''),
            description: `Experience high-quality sound with the ${name}. Features advanced noise cancellation and long battery life.`,
            price: Math.floor(Math.random() * 300 + 50) * 100, // $50 to $350
            stockQuantity: Math.floor(Math.random() * 100) + 10,
            maxPerOrder: 5,
            attributes: {
                Brand: brand,
                Color: color,
                Type: type,
                Connectivity: Math.random() > 0.5 ? 'Bluetooth 5.0' : 'Bluetooth 5.2',
                'Driver Size': Math.random() > 0.5 ? '40mm' : '50mm',
            },
            images: ['https://images.unsplash.com/photo-1505740420928-5e560c06d30e?w=800&q=80'],
            isActive: true
        });
    }

    console.log(`Seeding 60 headphones...`);
    await db.insert(products).values(newProducts);
    console.log('Seeding complete!');
    process.exit(0);
}

seed().catch(console.error);
