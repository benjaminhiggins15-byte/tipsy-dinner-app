// Data: custom-category CRUD (the gradient-palette "categories" library
// organizes recipes into) plus the shared gradient-generation helper, which
// recipe-listing code elsewhere still calls. `Recipe` and `getRecipesForCategory`
// stay in data.ts for now — both depend on code (CookEvent /
// getSavedRecipesForCategory) not yet extracted out of data.ts.

import { supabase } from '../../lib/supabase';
import { getCurrentUserId } from './shared';

// Gradient palette for categories
const GRADIENT_PALETTE = [
  "linear-gradient(135deg, #C17F4A 0%, #8B4513 100%)",
  "linear-gradient(135deg, #5B8FA8 0%, #2C5F7F 100%)",
  "linear-gradient(135deg, #7AAF8A 0%, #4A7A5A 100%)",
  "linear-gradient(135deg, #C4A84A 0%, #8B6914 100%)",
  "linear-gradient(135deg, #A0785A 0%, #6B4A2A 100%)",
  "linear-gradient(135deg, #C4A882 0%, #8B7355 100%)",
  "linear-gradient(135deg, #D4844A 0%, #A0522D 100%)",
  "linear-gradient(135deg, #E8C97A 0%, #B8942A 100%)",
];

// Export gradient palette as categories for NewCategory component compatibility
export const categories = GRADIENT_PALETTE.map((gradient, index) => ({
  key: `gradient-${index}`,
  label: `Gradient ${index + 1}`,
  gradient,
}));

export type CustomCategory = { key: string; label: string; gradient: string };

// Generate consistent gradient from UUID
export function generateGradientFromUUID(uuid: string): string {
  let hash = 0;
  for (let i = 0; i < Math.min(uuid.length, 8); i++) {
    hash += uuid.charCodeAt(i);
  }
  return GRADIENT_PALETTE[hash % GRADIENT_PALETTE.length];
}

export async function loadCustomCategories(): Promise<CustomCategory[]> {
  const userId = await getCurrentUserId();
  if (!userId) {
    return [];
  }

  try {
    const { data: categories, error } = await supabase
      .from('categories')
      .select('id, name')
      .eq('user_id', userId)
      .order('created_at', { ascending: true });

    if (error) throw error;

    return (categories || []).map((cat) => ({
      key: cat.id,
      label: cat.name,
      gradient: generateGradientFromUUID(cat.id),
    }));
  } catch (error) {
    console.error('Error loading categories:', error);
    return [];
  }
}

export async function saveCustomCategory(name: string, gradient: string): Promise<CustomCategory> {
  const userId = await getCurrentUserId();
  if (!userId) {
    throw new Error('Cannot save category: no user session');
  }

  try {
    const { data: category, error } = await supabase
      .from('categories')
      .insert({
        user_id: userId,
        name: name,
      })
      .select()
      .single();

    if (error) throw error;

    return {
      key: category.id,
      label: category.name,
      gradient: generateGradientFromUUID(category.id),
    };
  } catch (error) {
    console.error('Error saving category:', error);
    throw error;
  }
}

export async function deleteCustomCategory(key: string): Promise<void> {
  const userId = await getCurrentUserId();
  if (!userId) {
    console.error('Cannot delete category: no user session');
    return;
  }

  try {
    // First delete all recipe_categories join rows for this category
    const { error: joinError } = await supabase
      .from('recipe_categories')
      .delete()
      .eq('category_id', key)
      .eq('user_id', userId);

    if (joinError) throw joinError;

    // Then delete the category itself
    const { error } = await supabase
      .from('categories')
      .delete()
      .eq('id', key)
      .eq('user_id', userId);

    if (error) throw error;
  } catch (error) {
    console.error('Error deleting category:', error);
  }
}

export async function updateCustomCategory(key: string, name: string, gradient: string): Promise<boolean> {
  const userId = await getCurrentUserId();
  if (!userId) {
    console.error('Cannot update category: no user session');
    return false;
  }

  try {
    const { data, error } = await supabase
      .from('categories')
      .update({ name })
      .eq('id', key)
      .eq('user_id', userId)
      .select('id');

    if (error) throw error;

    if (!data || data.length === 0) {
      console.error('Update category matched 0 rows (id/user_id mismatch or already deleted):', key);
      return false;
    }

    return true;
  } catch (error) {
    console.error('Error updating category:', error);
    return false;
  }
}

export async function findCustomCategory(key: string): Promise<CustomCategory | null> {
  const userId = await getCurrentUserId();
  if (!userId) {
    return null;
  }

  try {
    const { data: category, error } = await supabase
      .from('categories')
      .select('id, name')
      .eq('id', key)
      .eq('user_id', userId)
      .single();

    if (error) throw error;

    return {
      key: category.id,
      label: category.name,
      gradient: generateGradientFromUUID(category.id),
    };
  } catch (error) {
    console.error('Error finding category:', error);
    return null;
  }
}

export async function getAllCategories(): Promise<{ key: string; label: string; gradient: string }[]> {
  return await loadCustomCategories();
}
