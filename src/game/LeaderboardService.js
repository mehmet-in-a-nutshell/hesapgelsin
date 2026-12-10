/**
 * LeaderboardService.js
 * Global Online Leaderboard integration via Supabase REST API & LocalStorage Fallback.
 */

// Supabase Configuration
export const SUPABASE_URL = 'https://nmgqypfmlzvrvvzdlelo.supabase.co';
export const SUPABASE_ANON_KEY = 'sb_publishable_RFzoHg4FAv0JQJCW-MVLtA_tDbOOlsk';

const PROJECT_REF = (SUPABASE_URL.match(/^https:\/\/([^.]+)\.supabase\.co/) || [])[1] || 'default';
const LOCAL_LEADERBOARD_KEY = `cafe_tycoon_leaderboard_${PROJECT_REF}`;
const LEGACY_LEADERBOARD_KEY = 'cafe_tycoon_leaderboard';

export class LeaderboardService {
  static isConfigured() {
    return SUPABASE_URL && 
           SUPABASE_URL.startsWith('https://') &&
           !SUPABASE_URL.includes('YOUR_SUPABASE_PROJECT_ID') && 
           SUPABASE_ANON_KEY && 
           !SUPABASE_ANON_KEY.includes('YOUR_SUPABASE_ANON_KEY');
  }

  /**
   * Lightweight non-blocking ping on game load so every site visit resets
   * Supabase Free tier's 7-day inactivity pause timer.
   */
  static keepAlive() {
    if (!this.isConfigured()) return;
    fetch(`${SUPABASE_URL}/rest/v1/leaderboard?select=id&limit=1`, {
      method: 'GET',
      headers: {
        'apikey': SUPABASE_ANON_KEY,
        'Authorization': `Bearer ${SUPABASE_ANON_KEY}`
      }
    }).catch(() => {});
  }

  /**
   * Fetch leaderboard entries (first tries Supabase REST API, then falls back to LocalStorage)
   */
  static async getEntries() {
    let entries = [];
    let remoteSuccess = false;
    if (this.isConfigured()) {
      try {
        const response = await fetch(`${SUPABASE_URL}/rest/v1/leaderboard?select=*&order=money.desc&limit=50`, {
          method: 'GET',
          headers: {
            'apikey': SUPABASE_ANON_KEY,
            'Authorization': `Bearer ${SUPABASE_ANON_KEY}`,
            'Content-Type': 'application/json'
          }
        });

        if (response.ok) {
          const data = await response.json();
          if (Array.isArray(data)) {
            remoteSuccess = true;
            entries = data.map(item => ({
              userName: item.user_name,
              cafeName: item.cafe_name,
              locationName: item.location_name,
              days: item.days,
              customersServed: item.customers_served,
              missedCustomers: item.missed_customers,
              successRate: item.success_rate,
              money: Number(item.money),
              reputation: Number(item.reputation),
              date: item.created_at ? new Date(item.created_at).toLocaleDateString('tr-TR') : new Date().toLocaleDateString('tr-TR')
            }));
          }
        } else {
          console.warn('Supabase fetch returned non-ok status:', response.status);
        }
      } catch (err) {
        console.warn('Failed to fetch global leaderboard from Supabase, falling back to LocalStorage:', err);
      }
    }

    const localEntries = this.getLocalEntries();

    // Offline fallback: if Supabase could not be reached, show local backup entries
    if (!remoteSuccess) {
      return localEntries.slice(0, 50);
    }

    // Online: Supabase is source of truth; only merge just-saved local entries (< 2 min old)
    // so a freshly completed run appears immediately even before remote indexing settles.
    const now = Date.now();
    const map = new Map();

    entries.forEach(item => {
      const key = `${item.userName}_${item.cafeName}_${item.money}_${item.days}`;
      map.set(key, item);
    });

    localEntries.forEach(item => {
      const isJustSaved = item.savedAt && (now - item.savedAt < 120000);
      if (!isJustSaved) return;
      const key = `${item.userName}_${item.cafeName}_${item.money}_${item.days}`;
      if (!map.has(key)) {
        map.set(key, item);
      }
    });

    const combined = Array.from(map.values());
    combined.sort((a, b) => (Number(b.money) || 0) - (Number(a.money) || 0));
    return combined.slice(0, 50);
  }

  /**
   * Save a new score entry to Supabase REST API and LocalStorage
   */
  static async saveEntry(entry) {
    // 1. Save locally
    this.saveLocalEntry(entry);

    // 2. Save globally to Supabase if configured
    if (this.isConfigured()) {
      try {
        const payload = {
          user_name: entry.userName || 'Mehmet',
          cafe_name: entry.cafeName || 'Ekin Cafe',
          location_name: entry.locationName || 'Üniversite Kampüsü',
          days: Number(entry.days) || 1,
          customers_served: Number(entry.customersServed) || 0,
          missed_customers: Number(entry.missedCustomers) || 0,
          success_rate: (entry.successRate !== undefined && !isNaN(entry.successRate)) ? Number(entry.successRate) : 100,
          money: Math.floor(Number(entry.money) || 0),
          reputation: Number(entry.reputation) || 4.2
        };

        const response = await fetch(`${SUPABASE_URL}/rest/v1/leaderboard`, {
          method: 'POST',
          headers: {
            'apikey': SUPABASE_ANON_KEY,
            'Authorization': `Bearer ${SUPABASE_ANON_KEY}`,
            'Content-Type': 'application/json',
            'Prefer': 'return=minimal'
          },
          body: JSON.stringify(payload)
        });

        if (!response.ok) {
          console.warn('Supabase save returned non-ok status:', response.status);
        } else {
          console.log('[LeaderboardService] Successfully saved score to global Supabase leaderboard!');
        }
      } catch (err) {
        console.warn('Failed to save score to Supabase global leaderboard:', err);
      }
    }
  }

  static getLocalEntries() {
    try {
      // Remove stale cache left over from the retired Supabase database
      if (localStorage.getItem(LEGACY_LEADERBOARD_KEY)) {
        localStorage.removeItem(LEGACY_LEADERBOARD_KEY);
      }
      const raw = localStorage.getItem(LOCAL_LEADERBOARD_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          return parsed.sort((a, b) => (Number(b.money) || 0) - (Number(a.money) || 0));
        }
      }
    } catch (e) {
      console.warn('Failed to load local leaderboard:', e);
    }
    return [];
  }

  static saveLocalEntry(entry) {
    try {
      let entries = this.getLocalEntries();
      entries.push({ ...entry, savedAt: Date.now() });
      entries.sort((a, b) => (Number(b.money) || 0) - (Number(a.money) || 0));
      const trimmed = entries.slice(0, 50);
      localStorage.setItem(LOCAL_LEADERBOARD_KEY, JSON.stringify(trimmed));
    } catch (e) {
      console.error('Failed to save score locally:', e);
    }
  }
}
