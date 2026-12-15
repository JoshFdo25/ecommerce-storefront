import { Request, Response } from 'express';
import { customers, customerProfiles, orders, orderItems, products } from '../db/schema';
import { eq, desc, inArray } from 'drizzle-orm';
import { withCustomerTransaction } from '../db/utils';
import { createClient } from '@supabase/supabase-js';
import sharp from 'sharp';

const supabaseUrl = process.env.SUPABASE_URL!;
const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY!;
const supabase = createClient(supabaseUrl, supabaseKey);

export const uploadAvatar = async (req: Request, res: Response): Promise<void> => {
  try {
    const customerId = req.customer?.id || req.user?.id;
    if (!customerId) {
      res.status(401).json({ error: 'Customer unauthorized' });
      return;
    }

    if (!req.file) {
      res.status(400).json({ error: 'No image file provided.' });
      return;
    }

    const { fileTypeFromBuffer } = await import('file-type');
    const type = await fileTypeFromBuffer(req.file.buffer);
    
    if (!type || !type.mime.startsWith('image/')) {
      res.status(400).json({ error: 'Invalid file type. Only images are allowed.' });
      return;
    }

    const processedImageBuffer = await sharp(req.file.buffer)
      .resize(400, 400, { fit: 'cover' })
      .webp({ quality: 80 })
      .toBuffer();

    const fileName = `${customerId}/avatar.webp`;
    
    const { error: uploadError } = await supabase
      .storage
      .from('avatars')
      .upload(fileName, processedImageBuffer, {
        contentType: 'image/webp',
        upsert: true
      });

    if (uploadError) {
      console.error('Supabase upload error:', uploadError);
      res.status(500).json({ error: 'Failed to upload image to storage.' });
      return;
    }

    const { data: { publicUrl } } = supabase
      .storage
      .from('avatars')
      .getPublicUrl(fileName);

    const cacheBustedUrl = `${publicUrl}?t=${new Date().getTime()}`;

    await withCustomerTransaction(customerId, async (tx) => {
      await tx.update(customerProfiles)
        .set({ avatarUrl: cacheBustedUrl, updatedAt: new Date() })
        .where(eq(customerProfiles.customerId, customerId));
    });

    res.status(200).json({
      message: 'Avatar updated successfully',
      avatarUrl: cacheBustedUrl
    });

  } catch (error) {
    console.error('Error uploading avatar:', error);
    res.status(500).json({ error: 'Internal server error during upload.' });
  }
};

export const getProfile = async (req: Request, res: Response): Promise<void> => {
  try {
    const customerId = req.customer?.id || req.user?.id;
    if (!customerId) {
      res.status(401).json({ error: 'Customer unauthorized' });
      return;
    }

    const profile = await withCustomerTransaction(customerId, async (tx) => {
      return await tx.select({
        firstName: customerProfiles.firstName,
        lastName: customerProfiles.lastName,
        phone: customerProfiles.phone,
        avatarUrl: customerProfiles.avatarUrl,
        shippingAddress: customerProfiles.shippingAddress,
        email: customers.email
      })
      .from(customerProfiles)
      .innerJoin(customers, eq(customerProfiles.customerId, customers.id))
      .where(eq(customerProfiles.customerId, customerId))
      .limit(1);
    });

    if (profile.length === 0) {
      res.status(404).json({ error: 'Profile not found' });
      return;
    }

    res.json(profile[0]);
  } catch (error) {
    console.error('Error fetching profile:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

export const updateProfile = async (req: Request, res: Response): Promise<void> => {
  try {
    const customerId = req.customer?.id || req.user?.id;
    if (!customerId) {
      res.status(401).json({ error: 'Customer unauthorized' });
      return;
    }

    const { firstName, lastName, phone, shippingAddress } = req.body;

    const updateData: Record<string, any> = {
      updatedAt: new Date(),
    };
    if (firstName !== undefined) updateData.firstName = firstName;
    if (lastName !== undefined) updateData.lastName = lastName;
    if (phone !== undefined) updateData.phone = phone;
    if (shippingAddress !== undefined) updateData.shippingAddress = shippingAddress;

    await withCustomerTransaction(customerId, async (tx) => {
      await tx.update(customerProfiles)
        .set(updateData)
        .where(eq(customerProfiles.customerId, customerId));
    });

    res.json({ success: true, message: 'Profile updated successfully' });
  } catch (error) {
    console.error('Error updating profile:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

export const getOrders = async (req: Request, res: Response): Promise<void> => {
  try {
    const customerId = req.customer?.id || req.user?.id;
    if (!customerId) {
      res.status(401).json({ error: 'Customer unauthorized' });
      return;
    }

    const enrichedOrders = await withCustomerTransaction(customerId, async (tx) => {
      const customerOrders = await tx.select()
        .from(orders)
        .where(eq(orders.customerId, customerId))
        .orderBy(desc(orders.createdAt));

      if (customerOrders.length === 0) {
        return [];
      }

      const orderIds = customerOrders.map((o: any) => o.id);
      const allItems = await tx.select({
        id: orderItems.id,
        orderId: orderItems.orderId,
        productId: orderItems.productId,
        productNameAtPurchase: orderItems.productNameAtPurchase,
        quantity: orderItems.quantity,
        priceAtPurchase: orderItems.priceAtPurchase,
        images: products.images
      })
        .from(orderItems)
        .leftJoin(products, eq(orderItems.productId, products.id))
        .where(inArray(orderItems.orderId, orderIds));

      const itemsByOrderId = new Map<string, any[]>();
      for (const item of allItems) {
        const { orderId, ...itemWithoutOrderId } = item;
        const list = itemsByOrderId.get(orderId) || [];
        list.push(itemWithoutOrderId);
        itemsByOrderId.set(orderId, list);
      }

      return customerOrders.map((order: any) => ({
        ...order,
        items: itemsByOrderId.get(order.id) || [],
      }));
    });

    res.json(enrichedOrders);
  } catch (error) {
    console.error('Error fetching orders:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};
