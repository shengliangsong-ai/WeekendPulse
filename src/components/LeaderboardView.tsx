import {Calendar, Download, Pencil, Search, Trash2, UserPlus, X} from 'lucide-react';
import {useMemo, useState} from 'react';
import {downloadRidersCsv, formatDuration} from '../services/geoUtils';
import {idbCache} from '../services/indexedDb';
import {OwnerAuthRequiredError, ownerFetch} from '../services/ownerSession';
import type {ActivityType, PaceGroup, RideEvent, RiderMember} from '../types/cycling';

const SPORT_OPTIONS: ActivityType[] = [
  'Cycling',
  'Hiking',
  'Golf',
  'Running',
  'Skiing',
  'Boating',
  'Driving',
  'Other Sport',
];

interface LeaderboardViewProps {
  riders: RiderMember[];
  events?: RideEvent[];
  isOwner?: boolean;
  onRiderAdded: (rider: RiderMember) => void;
  onRiderUpdated?: (rider: RiderMember) => void;
  onRiderDeleted?: (riderId: string) => void;
  onOpenEvent?: (event: RideEvent) => void;
  onRequireOwnerAuth: () => void;
}

type SortKey = 'distance' | 'elevation' | 'rides' | 'speed';

export function LeaderboardView({
  riders,
  events = [],
  isOwner = false,
  onRiderAdded,
  onRiderUpdated,
  onRiderDeleted,
  onOpenEvent,
  onRequireOwnerAuth,
}: LeaderboardViewProps) {
  const [query, setQuery] = useState('');
  const [groupFilter, setGroupFilter] = useState<'all' | 'A-Peloton' | 'B-Tempo' | 'C-Social'>('all');
  const [sportFilter, setSportFilter] = useState<'all' | ActivityType>('all');
  const [sortBy, setSortBy] = useState<SortKey>('distance');
  const [showAddModal, setShowAddModal] = useState(false);

  const [newName, setNewName] = useState('');
  const [newCity, setNewCity] = useState('San Francisco');
  const [newSport, setNewSport] = useState<ActivityType>('Cycling');
  const [newBike, setNewBike] = useState('Road Bike');
  const [newPace, setNewPace] = useState<PaceGroup>('B-Tempo (15-17 mph)');
  const [submitting, setSubmitting] = useState(false);
  const [addError, setAddError] = useState<string | null>(null);

  const [editingRider, setEditingRider] = useState<RiderMember | null>(null);
  const [editName, setEditName] = useState('');
  const [editCity, setEditCity] = useState('');
  const [editSport, setEditSport] = useState<ActivityType>('Cycling');
  const [editBike, setEditBike] = useState('');
  const [editPace, setEditPace] = useState<PaceGroup>('B-Tempo (15-17 mph)');
  const [savingEdit, setSavingEdit] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);

  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [selectedRider, setSelectedRider] = useState<RiderMember | null>(null);

  const selectedRiderEvents = useMemo(() => {
    if (!selectedRider) return [];
    return events
      .filter(
        (ev) =>
          ev.attendeeIds?.includes(selectedRider.id) ||
          ev.recordedBy === selectedRider.name ||
          ev.topClimbers?.some((c) => c.riderId === selectedRider.id)
      )
      .slice(0, 8);
  }, [selectedRider, events]);

  const sortedRiders = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = riders.filter((r) => {
      if (groupFilter !== 'all' && !r.paceGroup.startsWith(groupFilter)) {
        return false;
      }
      if (sportFilter !== 'all' && (r.favoriteSport ?? 'Cycling') !== sportFilter) {
        return false;
      }
      if (!q) return true;
      return (
        r.name.toLowerCase().includes(q) ||
        r.city.toLowerCase().includes(q) ||
        r.bike.toLowerCase().includes(q) ||
        (r.favoriteSport ?? 'Cycling').toLowerCase().includes(q)
      );
    });

    return [...list].sort((a, b) => {
      if (sortBy === 'elevation') return b.totalElevationFt - a.totalElevationFt;
      if (sortBy === 'rides') return b.ridesAttended - a.ridesAttended;
      if (sortBy === 'speed') return b.bestAvgMph - a.bestAvgMph;
      return b.totalDistanceMi - a.totalDistanceMi;
    });
  }, [riders, query, groupFilter, sportFilter, sortBy]);

  const handleAddRider = async (e: React.FormEvent) => {
    e.preventDefault();
    setAddError(null);
    setSubmitting(true);
    try {
      const res = await ownerFetch('/api/riders', {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({
          name: newName.trim(),
          city: newCity.trim(),
          favoriteSport: newSport,
          bike: newBike.trim(),
          paceGroup: newPace,
        }),
      });
      if (!res.ok) {
        const body = (await res.json()) as {error?: string};
        throw new Error(body.error ?? 'Could not add member');
      }
      const created = (await res.json()) as RiderMember;
      await idbCache.saveRider(created);
      onRiderAdded(created);
      setNewName('');
      setShowAddModal(false);
    } catch (err) {
      if (err instanceof OwnerAuthRequiredError) {
        setShowAddModal(false);
        onRequireOwnerAuth();
      } else {
        setAddError(err instanceof Error ? err.message : 'Unable to add member.');
      }
    } finally {
      setSubmitting(false);
    }
  };

  const openEditModal = (rider: RiderMember) => {
    setEditingRider(rider);
    setEditName(rider.name);
    setEditCity(rider.city);
    setEditSport(rider.favoriteSport ?? 'Cycling');
    setEditBike(rider.bike);
    setEditPace(rider.paceGroup);
    setEditError(null);
    setConfirmDeleteId(null);
  };

  const handleSaveEditRider = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingRider) return;
    setEditError(null);
    setSavingEdit(true);
    try {
      const res = await ownerFetch(
        `/api/riders/${encodeURIComponent(editingRider.id)}`,
        {
          method: 'PATCH',
          headers: {'Content-Type': 'application/json'},
          body: JSON.stringify({
            name: editName.trim(),
            city: editCity.trim(),
            favoriteSport: editSport,
            bike: editBike.trim(),
            paceGroup: editPace,
          }),
        }
      );
      const data = (await res.json()) as RiderMember & {error?: string};
      if (!res.ok) {
        throw new Error(data.error ?? 'Could not update rider.');
      }
      await idbCache.saveRider(data);
      onRiderUpdated?.(data);
      setEditingRider(null);
    } catch (err) {
      if (err instanceof OwnerAuthRequiredError) {
        setEditingRider(null);
        onRequireOwnerAuth();
      } else {
        setEditError(err instanceof Error ? err.message : 'Unable to update rider.');
      }
    } finally {
      setSavingEdit(false);
    }
  };

  const handleDeleteRider = async (riderId: string) => {
    setActionError(null);
    setDeletingId(riderId);
    try {
      const res = await ownerFetch(`/api/riders/${encodeURIComponent(riderId)}`, {
        method: 'DELETE',
      });
      if (!res.ok) {
        const body = (await res.json()) as {error?: string};
        throw new Error(body.error ?? 'Could not remove rider.');
      }
      await idbCache.deleteRider(riderId);
      setConfirmDeleteId(null);
      onRiderDeleted?.(riderId);
    } catch (err) {
      if (err instanceof OwnerAuthRequiredError) {
        setConfirmDeleteId(null);
        onRequireOwnerAuth();
      } else {
        setActionError(err instanceof Error ? err.message : 'Remove failed.');
      }
    } finally {
      setDeletingId(null);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">
            Crew Roster &amp; Leaderboards
          </h1>
          <p className="text-xs text-slate-500 mt-0.5">
            {riders.length} active Weekend Pulse teammates · Ranked across outdoor distance, climbing, and weekend sessions
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={sortedRiders.length === 0}
            onClick={() => downloadRidersCsv(sortedRiders)}
            className="min-h-[40px] rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-40 transition-colors inline-flex items-center gap-1.5 whitespace-nowrap"
          >
            <Download className="w-3.5 h-3.5 text-amber-600" />
            Export CSV
          </button>

          {isOwner && (
            <button
              type="button"
              onClick={() => setShowAddModal(true)}
              className="min-h-[40px] rounded-lg bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800 transition-colors inline-flex items-center gap-2 whitespace-nowrap"
            >
              <UserPlus className="w-4 h-4" />
              Add Member
            </button>
          )}
        </div>
      </div>

      {actionError && (
        <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-xs font-medium text-red-800">
          {actionError}
        </div>
      )}

      {/* Search, Sport Filter, Pace Filter & Sort Controls */}
      <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-3">
        <div className="flex flex-col md:flex-row gap-3">
          <div className="relative flex-1">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Find member by name, city, sport, or gear..."
              className="w-full min-h-[42px] rounded-lg border border-slate-300 pl-9 pr-3 text-sm focus:outline-none focus:ring-2 focus:ring-amber-500"
            />
          </div>

          <select
            aria-label="Filter by favorite sport"
            value={sportFilter}
            onChange={(e) => setSportFilter(e.target.value as 'all' | ActivityType)}
            className="min-h-[42px] rounded-lg border border-slate-300 px-3 text-xs font-medium bg-white"
          >
            <option value="all">All Sports</option>
            {SPORT_OPTIONS.map((sp) => (
              <option key={sp} value={sp}>
                {sp}
              </option>
            ))}
          </select>

          <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg overflow-x-auto">
            {(
              [
                {key: 'distance', label: 'Distance'},
                {key: 'elevation', label: 'Elevation'},
                {key: 'rides', label: 'Sessions'},
                {key: 'speed', label: 'Top Pace'},
              ] as const
            ).map((s) => (
              <button
                key={s.key}
                type="button"
                onClick={() => setSortBy(s.key)}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 min-h-[34px] ${
                  sortBy === s.key
                    ? 'bg-white text-slate-900 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {s.label}
              </button>
            ))}
          </div>
        </div>

        <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
          {(
            [
              {id: 'all', label: `All Members (${riders.length})`},
              {id: 'A-Peloton', label: 'A-Peloton (18+ mph)'},
              {id: 'B-Tempo', label: 'B-Tempo (15-17 mph)'},
              {id: 'C-Social', label: 'C-Social (12-14 mph)'},
            ] as const
          ).map((grp) => (
            <button
              key={grp.id}
              type="button"
              onClick={() => setGroupFilter(grp.id)}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 min-h-[34px] ${
                groupFilter === grp.id
                  ? 'bg-slate-900 text-white'
                  : 'bg-slate-100 text-slate-600 hover:text-slate-900'
              }`}
            >
              {grp.label}
            </button>
          ))}
        </div>
      </div>

      {/* High-Density Leaderboard Table */}
      <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50 text-[11px] font-semibold text-slate-500">
                <th className="py-3 px-4 w-14">Rank</th>
                <th className="py-3 px-4">Member</th>
                <th className="py-3 px-4 hidden sm:table-cell">Pace Group</th>
                <th className="py-3 px-4 text-right">Distance</th>
                <th className="py-3 px-4 text-right">Elevation Gain</th>
                <th className="py-3 px-4 text-right hidden md:table-cell">Sessions</th>
                <th className="py-3 px-4 text-right hidden lg:table-cell">Best Avg</th>
                {isOwner && (
                  <th className="py-3 px-4 text-right w-28">Actions</th>
                )}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-sm">
              {sortedRiders.map((rider, idx) => (
                <tr
                  key={rider.id}
                  onClick={() => setSelectedRider(rider)}
                  className="hover:bg-slate-50/80 transition-colors cursor-pointer"
                >
                  <td className="py-3 px-4 font-mono text-xs font-semibold text-slate-500 tabular-nums">
                    {String(idx + 1).padStart(2, '0')}
                  </td>
                  <td className="py-3 px-4">
                    <div className="flex items-center gap-3">
                      <div className="w-8 h-8 rounded-full bg-slate-100 text-slate-700 font-semibold text-xs flex items-center justify-center shrink-0">
                        {rider.initials}
                      </div>
                      <div className="min-w-0">
                        <p className="font-medium text-slate-900 truncate">
                          {rider.name}
                        </p>
                        <p className="text-xs text-slate-500 truncate">
                          {rider.favoriteSport ?? 'Cycling'} · {rider.city} · {rider.bike}
                        </p>
                      </div>
                    </div>
                  </td>
                  <td className="py-3 px-4 text-xs text-slate-600 hidden sm:table-cell whitespace-nowrap">
                    {rider.paceGroup}
                  </td>
                  <td className="py-3 px-4 text-right font-mono font-semibold text-slate-900 tabular-nums whitespace-nowrap">
                    {rider.totalDistanceMi.toLocaleString()} mi
                  </td>
                  <td className="py-3 px-4 text-right font-mono font-semibold text-amber-700 tabular-nums whitespace-nowrap">
                    +{rider.totalElevationFt.toLocaleString()} ft
                  </td>
                  <td className="py-3 px-4 text-right font-mono text-slate-700 tabular-nums hidden md:table-cell">
                    {rider.ridesAttended}
                  </td>
                  <td className="py-3 px-4 text-right font-mono text-slate-600 tabular-nums hidden lg:table-cell">
                    {rider.bestAvgMph.toFixed(1)} mph
                  </td>
                  {isOwner && (
                    <td
                      className="py-3 px-4 text-right whitespace-nowrap"
                      onClick={(e) => e.stopPropagation()}
                    >
                      {confirmDeleteId === rider.id ? (
                        <div className="inline-flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteId(null)}
                            className="rounded-md border border-slate-300 bg-white px-2 py-1 text-[11px] font-semibold text-slate-600 hover:bg-slate-50"
                          >
                            Cancel
                          </button>
                          <button
                            type="button"
                            disabled={deletingId === rider.id}
                            onClick={() => void handleDeleteRider(rider.id)}
                            className="rounded-md bg-red-600 px-2 py-1 text-[11px] font-semibold text-white hover:bg-red-700 disabled:opacity-50"
                          >
                            {deletingId === rider.id ? '...' : 'Confirm'}
                          </button>
                        </div>
                      ) : (
                        <div className="inline-flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => openEditModal(rider)}
                            aria-label={`Edit ${rider.name}`}
                            title="Edit rider"
                            className="min-h-[32px] min-w-[32px] inline-flex items-center justify-center rounded-md border border-slate-200 text-slate-500 hover:text-slate-900 hover:bg-slate-100"
                          >
                            <Pencil className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteId(rider.id)}
                            aria-label={`Remove ${rider.name}`}
                            title="Remove rider"
                            className="min-h-[32px] min-w-[32px] inline-flex items-center justify-center rounded-md border border-slate-200 text-slate-400 hover:text-red-700 hover:border-red-200"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      )}
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* Add Rider Modal */}
      {showAddModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
        >
          <form
            onSubmit={(e) => void handleAddRider(e)}
            className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 shadow-xl space-y-4"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-lg font-bold text-slate-900">
                Join Weekend Pulse Roster
              </h3>
              <button
                type="button"
                onClick={() => setShowAddModal(false)}
                className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg text-slate-400 hover:bg-slate-100"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Full Name
              </label>
              <input
                type="text"
                required
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                placeholder="Jordan Taylor"
                className="w-full min-h-[42px] rounded-lg border border-slate-300 px-3 text-sm"
              />
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Bay Area City
                </label>
                <input
                  type="text"
                  required
                  value={newCity}
                  onChange={(e) => setNewCity(e.target.value)}
                  className="w-full min-h-[42px] rounded-lg border border-slate-300 px-3 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Pace Group
                </label>
                <select
                  value={newPace}
                  onChange={(e) => setNewPace(e.target.value as PaceGroup)}
                  className="w-full min-h-[42px] rounded-lg border border-slate-300 px-2 text-xs bg-white"
                >
                  <option value="A-Peloton (18+ mph)">A-Peloton (18+ mph)</option>
                  <option value="B-Tempo (15-17 mph)">B-Tempo (15-17 mph)</option>
                  <option value="C-Social (12-14 mph)">C-Social (12-14 mph)</option>
                </select>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Favorite Sport
                </label>
                <select
                  value={newSport}
                  onChange={(e) => setNewSport(e.target.value as ActivityType)}
                  className="w-full min-h-[42px] rounded-lg border border-slate-300 px-2 text-xs bg-white"
                >
                  {SPORT_OPTIONS.map((sp) => (
                    <option key={sp} value={sp}>
                      {sp}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Gear / Bike
                </label>
                <input
                  type="text"
                  value={newBike}
                  onChange={(e) => setNewBike(e.target.value)}
                  className="w-full min-h-[42px] rounded-lg border border-slate-300 px-3 text-sm"
                />
              </div>
            </div>

            {addError && <p className="text-xs text-red-700">{addError}</p>}

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setShowAddModal(false)}
                className="min-h-[40px] rounded-lg border border-slate-300 px-4 py-2 text-xs font-semibold text-slate-700"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={submitting}
                className="min-h-[40px] rounded-lg bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
              >
                {submitting ? 'Adding...' : 'Add Member'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Edit Rider Modal */}
      {editingRider && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
        >
          <form
            onSubmit={(e) => void handleSaveEditRider(e)}
            className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 shadow-xl space-y-4"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-lg font-bold text-slate-900">
                Edit Member Profile
              </h3>
              <button
                type="button"
                onClick={() => setEditingRider(null)}
                className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg text-slate-400 hover:bg-slate-100"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Full Name
              </label>
              <input
                type="text"
                required
                value={editName}
                onChange={(e) => setEditName(e.target.value)}
                className="w-full min-h-[42px] rounded-lg border border-slate-300 px-3 text-sm"
              />
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Bay Area City
                </label>
                <input
                  type="text"
                  required
                  value={editCity}
                  onChange={(e) => setEditCity(e.target.value)}
                  className="w-full min-h-[42px] rounded-lg border border-slate-300 px-3 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Pace Group
                </label>
                <select
                  value={editPace}
                  onChange={(e) => setEditPace(e.target.value as PaceGroup)}
                  className="w-full min-h-[42px] rounded-lg border border-slate-300 px-2 text-xs bg-white"
                >
                  <option value="A-Peloton (18+ mph)">A-Peloton (18+ mph)</option>
                  <option value="B-Tempo (15-17 mph)">B-Tempo (15-17 mph)</option>
                  <option value="C-Social (12-14 mph)">C-Social (12-14 mph)</option>
                </select>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Favorite Sport
                </label>
                <select
                  value={editSport}
                  onChange={(e) => setEditSport(e.target.value as ActivityType)}
                  className="w-full min-h-[42px] rounded-lg border border-slate-300 px-2 text-xs bg-white"
                >
                  {SPORT_OPTIONS.map((sp) => (
                    <option key={sp} value={sp}>
                      {sp}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Gear / Bike
                </label>
                <input
                  type="text"
                  value={editBike}
                  onChange={(e) => setEditBike(e.target.value)}
                  className="w-full min-h-[42px] rounded-lg border border-slate-300 px-3 text-sm"
                />
              </div>
            </div>

            {editError && <p className="text-xs text-red-700">{editError}</p>}

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setEditingRider(null)}
                className="min-h-[40px] rounded-lg border border-slate-300 px-4 py-2 text-xs font-semibold text-slate-700"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={savingEdit}
                className="min-h-[40px] rounded-lg bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
              >
                {savingEdit ? 'Saving...' : 'Save Changes'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Rider Season Profile Modal */}
      {selectedRider && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
          aria-label={`${selectedRider.name} season profile`}
        >
          <div className="w-full max-w-lg max-h-[88vh] overflow-y-auto rounded-2xl border border-slate-200 bg-white p-6 shadow-xl space-y-5">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-3 min-w-0">
                <div className="w-11 h-11 rounded-full bg-slate-900 text-white font-bold text-sm flex items-center justify-center shrink-0">
                  {selectedRider.initials}
                </div>
                <div className="min-w-0">
                  <h3 className="text-lg font-bold text-slate-900 truncate">
                    {selectedRider.name}
                  </h3>
                  <p className="text-xs text-slate-500 truncate">
                    {selectedRider.city} · {selectedRider.paceGroup} · Joined {selectedRider.joinedYear}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setSelectedRider(null)}
                aria-label="Close member profile"
                className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg text-slate-400 hover:bg-slate-100 shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <p className="text-xs text-slate-600">
              Sport: <strong className="text-slate-900">{selectedRider.favoriteSport ?? 'Cycling'}</strong> · Gear:{' '}
              <strong className="text-slate-900">{selectedRider.bike}</strong> · Streak:{' '}
              <strong className="font-mono text-amber-700 tabular-nums">
                {selectedRider.saturdayStreak} weekends
              </strong>
            </p>

            <div className="rounded-xl border border-slate-200 grid grid-cols-2 sm:grid-cols-4 divide-y sm:divide-y-0 sm:divide-x divide-slate-200">
              <div className="p-3">
                <p className="text-[11px] text-slate-500">Distance</p>
                <p className="mt-0.5 text-sm font-bold font-mono text-slate-900 tabular-nums">
                  {selectedRider.totalDistanceMi.toLocaleString()} mi
                </p>
              </div>
              <div className="p-3">
                <p className="text-[11px] text-slate-500">Climbing</p>
                <p className="mt-0.5 text-sm font-bold font-mono text-amber-700 tabular-nums">
                  +{selectedRider.totalElevationFt.toLocaleString()} ft
                </p>
              </div>
              <div className="p-3">
                <p className="text-[11px] text-slate-500">Sessions</p>
                <p className="mt-0.5 text-sm font-bold font-mono text-slate-900 tabular-nums">
                  {selectedRider.ridesAttended}
                </p>
              </div>
              <div className="p-3">
                <p className="text-[11px] text-slate-500">Best Avg</p>
                <p className="mt-0.5 text-sm font-bold font-mono text-slate-900 tabular-nums">
                  {selectedRider.bestAvgMph.toFixed(1)} mph
                </p>
              </div>
            </div>

            <div className="space-y-2">
              <h4 className="text-xs font-semibold text-slate-700">
                Recent Checked-In Weekend Sessions ({selectedRiderEvents.length})
              </h4>
              {selectedRiderEvents.length === 0 ? (
                <p className="text-xs text-slate-500 py-3">
                  No archived Saturday events linked to {selectedRider.name} yet. Check riders in when saving a Saturday ride to track event history here.
                </p>
              ) : (
                <div className="rounded-xl border border-slate-200 divide-y divide-slate-100">
                  {selectedRiderEvents.map((ev) => (
                    <button
                      key={ev.id}
                      type="button"
                      onClick={() => {
                        setSelectedRider(null);
                        onOpenEvent?.(ev);
                      }}
                      className="w-full text-left px-3.5 py-2.5 hover:bg-slate-50 flex items-center justify-between gap-3 transition-colors"
                    >
                      <div className="min-w-0">
                        <p className="text-xs font-medium text-slate-900 truncate">
                          {ev.routeName}
                        </p>
                        <p className="text-[11px] font-mono text-slate-500 tabular-nums inline-flex items-center gap-1.5">
                          <Calendar className="w-3 h-3 text-amber-600" />
                          {ev.date} · {ev.region} · {formatDuration(ev.durationMin)}
                        </p>
                      </div>
                      <span className="text-xs font-mono font-semibold text-slate-700 tabular-nums shrink-0">
                        {ev.distanceMi} mi
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
