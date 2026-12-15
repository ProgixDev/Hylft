import { Injectable, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createClient, SupabaseClient } from '@supabase/supabase-js';
import { ListExercisesQueryDto } from './dto/list-exercises-query.dto';

const CATALOG_COLUMNS =
  'id, external_id, name, body_part, target_muscle, secondary_muscles, equipment, difficulty, gif_url, featured_rank';
const CATALOG_PAGE_SIZE = 1000;

@Injectable()
export class ExercisesService {
  private supabase: SupabaseClient;

  constructor(config: ConfigService) {
    this.supabase = createClient(
      config.get<string>('SUPABASE_URL')!,
      config.get<string>('SUPABASE_SERVICE_ROLE_KEY')!,
    );
  }

  async list(q: ListExercisesQueryDto) {
    const limit = q.limit ?? 50;
    let query = this.supabase
      .from('exercises')
      .select('*')
      .order('name', { ascending: true })
      .limit(limit);

    if (q.body_part) query = query.eq('body_part', q.body_part);
    if (q.equipment) query = query.eq('equipment', q.equipment);
    if (q.difficulty) query = query.eq('difficulty', q.difficulty);
    if (q.exclude_featured) query = query.is('featured_rank', null);
    if (q.search) {
      // Keep user input from changing PostgREST's `.or()` filter syntax.
      const searchTerm = q.search
        .trim()
        .replace(/[,%*()[\]{}"\\]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();

      if (!searchTerm) return { items: [], next_cursor: null };

      const pattern = `%${searchTerm}%`;
      query = query.or(
        [
          `name.ilike.${pattern}`,
          `equipment.ilike.${pattern}`,
          `body_part.ilike.${pattern}`,
          `target_muscle.ilike.${pattern}`,
        ].join(','),
      );
    }
    if (q.cursor) query = query.gt('name', q.cursor);

    const { data, error } = await query;
    if (error) throw error;
    const rows = (data ?? []) as Array<{ name: string }>;
    return {
      items: rows,
      next_cursor: rows.length === limit ? rows[rows.length - 1].name : null,
    };
  }

  // Hand-picked exercises everyone uses, shown first in the picker
  async featured() {
    const { data, error } = await this.supabase
      .from('exercises')
      .select('*')
      .not('featured_rank', 'is', null)
      .order('featured_rank', { ascending: true });
    if (error) throw error;
    return { items: data ?? [] };
  }

  /**
   * The whole catalog in one answer, without the long `instructions` text
   * (~420 KB for 1,500 exercises). The app keeps this copy on the phone so
   * the exercise picker — list, search and filters — works without network.
   */
  async catalog() {
    const items: unknown[] = [];
    // PostgREST caps a single answer (1,000 rows by default): read in pages
    for (let from = 0; ; from += CATALOG_PAGE_SIZE) {
      const { data, error } = await this.supabase
        .from('exercises')
        .select(CATALOG_COLUMNS)
        .order('id', { ascending: true })
        .range(from, from + CATALOG_PAGE_SIZE - 1);
      if (error) throw error;
      items.push(...(data ?? []));
      if (!data || data.length < CATALOG_PAGE_SIZE) break;
    }
    return { items, count: items.length };
  }

  async byId(id: string) {
    const { data, error } = await this.supabase
      .from('exercises')
      .select('*')
      .eq('id', id)
      .single();
    if (error?.code === 'PGRST116')
      throw new NotFoundException('Exercise not found');
    if (error) throw error;
    return data;
  }

  async byExternalId(externalId: string) {
    const { data, error } = await this.supabase
      .from('exercises')
      .select('*')
      .eq('external_id', externalId)
      .single();
    if (error?.code === 'PGRST116')
      throw new NotFoundException('Exercise not found');
    if (error) throw error;
    return data;
  }

  async bodyParts() {
    const { data, error } = await this.supabase
      .from('exercises')
      .select('body_part')
      .order('body_part', { ascending: true });
    if (error) throw error;
    const set = new Set<string>();
    for (const r of (data ?? []) as Array<{ body_part: string }>) {
      if (r.body_part) set.add(r.body_part);
    }
    return { items: Array.from(set) };
  }

  async equipments() {
    const { data, error } = await this.supabase
      .from('exercises')
      .select('equipment')
      .order('equipment', { ascending: true });
    if (error) throw error;
    const set = new Set<string>();
    for (const r of (data ?? []) as Array<{ equipment: string }>) {
      if (r.equipment) set.add(r.equipment);
    }
    return { items: Array.from(set) };
  }
}
