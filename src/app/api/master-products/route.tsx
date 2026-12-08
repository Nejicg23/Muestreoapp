import { NextResponse } from 'next/server';
import { db } from '@/db';
import { masterProducts } from '@/db/schema';
import { requireServerAuth } from '@/lib/auth';
import { ensureSchemaUpToDate } from '@/db/ensure-schema';
import { ilike, or, desc, sql } from 'drizzle-orm';

export async function GET(request: Request) {
  try {
    const auth = await requireServerAuth();
    if (!auth.ok) {
      return NextResponse.json(
        { success: false, error: 'Acceso no autorizado. Debe iniciar sesión.' },
        { status: 401 }
      );
    }
    await ensureSchemaUpToDate();

    const { searchParams } = new URL(request.url);
    const query = searchParams.get('q')?.trim() || '';
    const rawLimit = parseInt(searchParams.get('limit') || '36', 10);
    const limit = Math.min(Math.max(Number.isNaN(rawLimit) ? 36 : rawLimit, 1), 200);
    const rawPage = parseInt(searchParams.get('page') || '1', 10);
    const page = Math.max(Number.isNaN(rawPage) ? 1 : rawPage, 1);
    const offset = (page - 1) * limit;

    const searchCondition = query
      ? or(
          ilike(masterProducts.sku, `%${query}%`),
          ilike(masterProducts.barcode, `%${query}%`),
          ilike(masterProducts.description, `%${query}%`)
        )
      : undefined;

    const [{ totalCount }] = await db
      .select({ totalCount: sql<number>`count(*)::int` })
      .from(masterProducts)
      .where(searchCondition);

    const products = await db
      .select()
      .from(masterProducts)
      .where(searchCondition)
      .orderBy(desc(masterProducts.updatedAt), masterProducts.sku)
      .limit(limit)
      .offset(offset);

    return NextResponse.json({
      success: true,
      products,
      total: products.length,
      totalCount: Number(totalCount || 0),
      page,
      limit,
      totalPages: Math.max(1, Math.ceil(Number(totalCount || 0) / limit)),
    });
  } catch (error: any) {
    console.error('Error fetching master products:', error);
    return NextResponse.json(
      { success: false, error: error.message || 'Error desconocido' },
      { status: 500 }
    );
  }
}

export async function POST(request: Request) {
  try {
    const auth = await requireServerAuth(['admin']);
    if (!auth.ok) {
      const status = auth.error.includes('Permiso denegado') ? 403 : 401;
      return NextResponse.json(
        { success: false, error: auth.error },
        { status }
      );
    }
    await ensureSchemaUpToDate();

    const body = await request.json();

    // Validación rigurosa de inputs
    const sku = typeof body.sku === 'string' ? body.sku.trim() : '';
    const description = typeof body.description === 'string' ? body.description.trim() : '';
    const boxCost = Number(body.boxCost);
    const packQuantity = parseInt(String(body.packQuantity || '1'), 10);

    if (!sku) {
      return NextResponse.json(
        { success: false, error: 'El SKU es obligatorio.' },
        { status: 400 }
      );
    }
    if (!description) {
      return NextResponse.json(
        { success: false, error: 'La descripción del producto es obligatoria.' },
        { status: 400 }
      );
    }
    if (isNaN(boxCost) || boxCost < 0) {
      return NextResponse.json(
        { success: false, error: 'El costo por caja debe ser un número mayor o igual a 0.' },
        { status: 400 }
      );
    }
    if (isNaN(packQuantity) || packQuantity <= 0) {
      return NextResponse.json(
        { success: false, error: 'El factor de empaque debe ser un entero mayor a 0.' },
        { status: 400 }
      );
    }

    const unitCostCalculated = boxCost > 0 && packQuantity > 0 ? (boxCost / packQuantity).toFixed(4) : '0';

    const [created] = await db.insert(masterProducts).values({
      sku,
      description,
      barcode: typeof body.barcode === 'string' ? body.barcode.trim() || undefined : undefined,
      boxCost: boxCost.toString(),
      packQuantity,
      unitCostCalculated,
      location: typeof body.location === 'string' ? body.location.trim() || undefined : undefined,
      isActive: body.isActive ?? true,
      createdAt: new Date(),
      updatedAt: new Date(),
    }).returning();

    return NextResponse.json({
      success: true,
      product: {
        ...created,
        boxCost: Number(created.boxCost),
        unitCostCalculated: created.unitCostCalculated ? Number(created.unitCostCalculated) : 0,
      }
    });
  } catch (error: any) {
    const pgCode = error?.code || error?.cause?.code;
    if (pgCode === '23505') {
      return NextResponse.json(
        { success: false, error: 'Ya existe un producto maestro registrado con ese SKU.' },
        { status: 409 }
      );
    }
    console.error('Error creating master product:', error);
    return NextResponse.json(
      { success: false, error: error.message || 'Error desconocido' },
      { status: 500 }
    );
  }
}
