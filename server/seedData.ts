import type {
  ActivityType,
  BayAreaRegion,
  BiometricSample,
  CyclingRoute,
  ElevationSample,
  PaceGroup,
  RideEvent,
  RiderMember,
  WellnessCheckIn,
} from '../src/types/cycling';

function interpolatePath(
  anchors: Array<{lat: number; lng: number; elevFt: number}>,
  totalDistanceMi: number,
  stepsPerSeg = 12
): {
  path: Array<{lat: number; lng: number}>;
  elevationProfile: ElevationSample[];
} {
  const path: Array<{lat: number; lng: number}> = [];
  const rawSamples: Array<{lat: number; lng: number; elevFt: number}> = [];

  for (let i = 0; i < anchors.length - 1; i++) {
    const a = anchors[i];
    const b = anchors[i + 1];
    for (let s = 0; s < stepsPerSeg; s++) {
      const t = s / stepsPerSeg;
      const lat = a.lat + (b.lat - a.lat) * t;
      const lng = a.lng + (b.lng - a.lng) * t;
      // Smooth sine interpolation for natural road elevation
      const ease = (1 - Math.cos(t * Math.PI)) / 2;
      const elevFt = Math.round(a.elevFt + (b.elevFt - a.elevFt) * ease);
      path.push({lat: Number(lat.toFixed(6)), lng: Number(lng.toFixed(6))});
      rawSamples.push({lat, lng, elevFt});
    }
  }
  const last = anchors[anchors.length - 1];
  path.push({lat: Number(last.lat.toFixed(6)), lng: Number(last.lng.toFixed(6))});
  rawSamples.push(last);

  const totalPts = rawSamples.length;
  const elevationProfile: ElevationSample[] = rawSamples.map((pt, idx) => {
    const distanceMi = Number(
      ((idx / Math.max(1, totalPts - 1)) * totalDistanceMi).toFixed(2)
    );
    const prev = rawSamples[Math.max(0, idx - 1)];
    const segDistFt = Math.max(
      120,
      (totalDistanceMi / Math.max(1, totalPts - 1)) * 5280
    );
    const gradePct =
      idx === 0
        ? 0
        : Number((((pt.elevFt - prev.elevFt) / segDistFt) * 100).toFixed(1));
    return {
      distanceMi,
      elevationFt: pt.elevFt,
      lat: Number(pt.lat.toFixed(6)),
      lng: Number(pt.lng.toFixed(6)),
      gradePct,
    };
  });

  return {path, elevationProfile};
}

export function buildSeedRoutes(): CyclingRoute[] {
  const marinData = interpolatePath(
    [
      {lat: 37.8591, lng: -122.4853, elevFt: 18}, // Sausalito Ferry
      {lat: 37.8324, lng: -122.4801, elevFt: 245}, // Alexander Ave Climb
      {lat: 37.8266, lng: -122.4995, elevFt: 920}, // Hawk Hill Summit
      {lat: 37.8318, lng: -122.5364, elevFt: 45}, // Rodeo Beach
      {lat: 37.8476, lng: -122.5178, elevFt: 410}, // Bunker Rd / Tunnel
      {lat: 37.8781, lng: -122.5284, elevFt: 190}, // Tennessee Valley Jct
      {lat: 37.9061, lng: -122.5449, elevFt: 85}, // Mill Valley Coffee Stop
      {lat: 37.8591, lng: -122.4853, elevFt: 18}, // Return Sausalito
    ],
    27.4,
    14
  );

  const skylineData = interpolatePath(
    [
      {lat: 37.4299, lng: -122.2539, elevFt: 380}, // Woodside Town Center
      {lat: 37.4021, lng: -122.2654, elevFt: 810}, // Old La Honda Rd lower
      {lat: 37.3818, lng: -122.2869, elevFt: 1740}, // Skyline Blvd & OLH Top
      {lat: 37.4192, lng: -122.3092, elevFt: 1995}, // Skeggs Point Lookout
      {lat: 37.4414, lng: -122.3177, elevFt: 1620}, // Kings Mountain Summit
      {lat: 37.4418, lng: -122.2886, elevFt: 960}, // Huddart Park Descent
      {lat: 37.4299, lng: -122.2539, elevFt: 380}, // Woodside Return
    ],
    28.8,
    15
  );

  const crystalData = interpolatePath(
    [
      {lat: 37.5779, lng: -122.3481, elevFt: 35}, // Burlingame Caltrain
      {lat: 37.5542, lng: -122.3621, elevFt: 290}, // Hillsborough Crest
      {lat: 37.5295, lng: -122.3612, elevFt: 340}, // Crystal Springs Dam
      {lat: 37.5521, lng: -122.3887, elevFt: 465}, // Sawyer Camp Trail North
      {lat: 37.5906, lng: -122.4119, elevFt: 510}, // San Andreas Trail
      {lat: 37.5899, lng: -122.3712, elevFt: 195}, // Millbrae Ridge
      {lat: 37.5779, lng: -122.3481, elevFt: 35}, // Return Burlingame
    ],
    26.2,
    14
  );

  const eastBayData = interpolatePath(
    [
      {lat: 37.8444, lng: -122.2519, elevFt: 210}, // Rockridge BART
      {lat: 37.8551, lng: -122.2268, elevFt: 890}, // Tunnel Road Climb
      {lat: 37.8719, lng: -122.2225, elevFt: 1580}, // Grizzly Peak Overlook
      {lat: 37.8957, lng: -122.2448, elevFt: 1320}, // Tilden / Wildcat Canyon
      {lat: 37.8824, lng: -122.2647, elevFt: 590}, // Spruce St Descent
      {lat: 37.8444, lng: -122.2519, elevFt: 210}, // Rockridge Finish
    ],
    25.6,
    15
  );

  const tiburonData = interpolatePath(
    [
      {lat: 37.8045, lng: -122.4648, elevFt: 14}, // Crissy Field East Beach
      {lat: 37.8199, lng: -122.4783, elevFt: 220}, // Golden Gate Bridge Span
      {lat: 37.8591, lng: -122.4853, elevFt: 20}, // Sausalito Waterfront
      {lat: 37.8878, lng: -122.4799, elevFt: 95}, // Strawberry Point
      {lat: 37.8736, lng: -122.4567, elevFt: 35}, // Tiburon Main St
      {lat: 37.9089, lng: -122.4664, elevFt: 260}, // Paradise Drive Ridge
      {lat: 37.9261, lng: -122.5072, elevFt: 45}, // Corte Madera Creek
      {lat: 37.8591, lng: -122.4853, elevFt: 20}, // Return Sausalito
    ],
    29.4,
    13
  );

  const diabloFoothillsData = interpolatePath(
    [
      {lat: 37.9019, lng: -122.0618, elevFt: 145}, // Walnut Creek Civic Park
      {lat: 37.8682, lng: -122.0365, elevFt: 310}, // Alamo Iron Horse Trail
      {lat: 37.8216, lng: -121.9999, elevFt: 375}, // Danville Plaza
      {lat: 37.8469, lng: -121.9571, elevFt: 940}, // Diablo Gate Rd Base
      {lat: 37.8825, lng: -121.9781, elevFt: 620}, // North Gate Foothills
      {lat: 37.9019, lng: -122.0618, elevFt: 145}, // Return Walnut Creek
    ],
    26.9,
    14
  );

  return [
    {
      id: 'marin-headlands-hawk-hill',
      name: 'Marin Headlands & Hawk Hill Loop',
      region: 'Marin',
      meetupSpot: 'Sausalito Ferry Landing',
      distanceMi: 27.4,
      elevationGainFt: 2420,
      estimatedDurationMin: 162,
      difficulty: 'Climbing Loop',
      description:
        'Classic Saturday morning coastal climb up Conzelman Road to Hawk Hill with Golden Gate overlooks, dropping to Rodeo Beach and returning through Mill Valley.',
      coverImage: '/src/assets/images/route_marin_headlands_1797142446048.jpg',
      waypoints: [
        {label: 'Sausalito Ferry Start', lat: 37.8591, lng: -122.4853},
        {label: 'Hawk Hill Summit', lat: 37.8266, lng: -122.4995},
        {label: 'Rodeo Beach Turnaround', lat: 37.8318, lng: -122.5364},
        {label: 'Mill Valley Depot', lat: 37.9061, lng: -122.5449},
      ],
      path: marinData.path,
      elevationProfile: marinData.elevationProfile,
      createdAt: '2026-09-01T15:00:00Z',
      createdBy: 'Marcus Chen',
    },
    {
      id: 'skyline-kings-redwood-loop',
      name: 'Skyline & Kings Mountain Redwoods',
      region: 'Peninsula',
      meetupSpot: 'Woodside Town Bakery',
      distanceMi: 28.8,
      elevationGainFt: 2890,
      estimatedDurationMin: 174,
      difficulty: 'Climbing Loop',
      description:
        'Shaded redwood ascent up Old La Honda to Skyline Boulevard, rolling past Skeggs Point before a sweeping descent down Kings Mountain into Woodside.',
      coverImage: '/src/assets/images/route_skyline_redwoods_1797142448184.jpg',
      waypoints: [
        {label: 'Woodside Start', lat: 37.4299, lng: -122.2539},
        {label: 'OLH / Skyline Top', lat: 37.3818, lng: -122.2869},
        {label: 'Skeggs Point', lat: 37.4192, lng: -122.3092},
        {label: 'Kings Mountain Top', lat: 37.4414, lng: -122.3177},
      ],
      path: skylineData.path,
      elevationProfile: skylineData.elevationProfile,
      createdAt: '2026-09-08T15:00:00Z',
      createdBy: 'Elena Alvarez',
    },
    {
      id: 'crystal-springs-sawyer-camp',
      name: 'Crystal Springs & Sawyer Camp Trail',
      region: 'Peninsula',
      meetupSpot: 'Burlingame Caltrain Plaza',
      distanceMi: 26.2,
      elevationGainFt: 1480,
      estimatedDurationMin: 148,
      difficulty: 'Steady Tempo',
      description:
        'Fast Saturday peloton loop climbing Hillsborough into Crystal Springs Reservoir, gliding along the car-free Sawyer Camp and San Andreas paved trails.',
      coverImage: '/src/assets/images/bay_area_hero_ride_1797142446172.jpg',
      waypoints: [
        {label: 'Burlingame Plaza', lat: 37.5779, lng: -122.3481},
        {label: 'Crystal Springs Dam', lat: 37.5295, lng: -122.3612},
        {label: 'Sawyer Camp Trail', lat: 37.5521, lng: -122.3887},
        {label: 'San Andreas Overlook', lat: 37.5906, lng: -122.4119},
      ],
      path: crystalData.path,
      elevationProfile: crystalData.elevationProfile,
      createdAt: '2026-09-15T15:00:00Z',
      createdBy: 'Devon Brooks',
    },
    {
      id: 'east-bay-tunnel-grizzly',
      name: 'Tunnel Road & Grizzly Peak Ridge',
      region: 'East Bay',
      meetupSpot: 'Rockridge BART Station',
      distanceMi: 25.6,
      elevationGainFt: 2640,
      estimatedDurationMin: 165,
      difficulty: 'Climbing Loop',
      description:
        'Iconic East Bay ridge ride ascending Tunnel Road to Grizzly Peak Boulevard with panoramic views across the Bay and Golden Gate, looping via Wildcat Canyon.',
      coverImage: '/src/assets/images/route_marin_headlands_1797142446048.jpg',
      waypoints: [
        {label: 'Rockridge Start', lat: 37.8444, lng: -122.2519},
        {label: 'Tunnel Rd Climb', lat: 37.8551, lng: -122.2268},
        {label: 'Grizzly Peak Lookout', lat: 37.8719, lng: -122.2225},
        {label: 'Wildcat Canyon', lat: 37.8957, lng: -122.2448},
      ],
      path: eastBayData.path,
      elevationProfile: eastBayData.elevationProfile,
      createdAt: '2026-09-22T15:00:00Z',
      createdBy: 'Priya Patel',
    },
    {
      id: 'tiburon-paradise-bridge',
      name: 'Golden Gate & Tiburon Paradise Loop',
      region: 'San Francisco',
      meetupSpot: 'Crissy Field Warming Hut',
      distanceMi: 29.4,
      elevationGainFt: 1690,
      estimatedDurationMin: 158,
      difficulty: 'Coastal Roll',
      description:
        'Cross the Golden Gate Bridge at sunrise, spin along the Sausalito waterfront and rolling Paradise Drive shoreline with espresso in Tiburon.',
      coverImage: '/src/assets/images/bay_area_hero_ride_1797142446172.jpg',
      waypoints: [
        {label: 'Crissy Field Start', lat: 37.8045, lng: -122.4648},
        {label: 'Golden Gate Midspan', lat: 37.8199, lng: -122.4783},
        {label: 'Tiburon Main St', lat: 37.8736, lng: -122.4567},
        {label: 'Paradise Dr Crest', lat: 37.9089, lng: -122.4664},
      ],
      path: tiburonData.path,
      elevationProfile: tiburonData.elevationProfile,
      createdAt: '2026-10-01T15:00:00Z',
      createdBy: 'Liam OConnor',
    },
    {
      id: 'diablo-foothills-rolling',
      name: 'Diablo Foothills & North Gate Loop',
      activityType: 'Cycling',
      region: 'East Bay',
      meetupSpot: 'Walnut Creek Civic Park',
      distanceMi: 26.9,
      elevationGainFt: 1910,
      estimatedDurationMin: 154,
      difficulty: 'Steady Tempo',
      description:
        'Sun-drenched Diablo Valley Saturday spin through Alamo and Danville before climbing the lower South Gate and North Gate foothills.',
      coverImage: '/src/assets/images/route_skyline_redwoods_1797142448184.jpg',
      waypoints: [
        {label: 'Walnut Creek Civic', lat: 37.9019, lng: -122.0618},
        {label: 'Danville Plaza', lat: 37.8216, lng: -121.9999},
        {label: 'Diablo South Gate', lat: 37.8469, lng: -121.9571},
        {label: 'North Gate Foothills', lat: 37.8825, lng: -121.9781},
      ],
      path: diabloFoothillsData.path,
      elevationProfile: diabloFoothillsData.elevationProfile,
      createdAt: '2026-10-08T15:00:00Z',
      createdBy: 'Hannah Kim',
    },
    ...buildMultiSportSeedRoutes(),
  ];
}

export function buildMultiSportSeedRoutes(): CyclingRoute[] {
  const dipseaHike = interpolatePath(
    [
      {lat: 37.9061, lng: -122.5449, elevFt: 75}, // Mill Valley Old Mill Park
      {lat: 37.9022, lng: -122.5625, elevFt: 680}, // Muir Woods Ridge Steps
      {lat: 37.9015, lng: -122.5892, elevFt: 1360}, // Cardiac Ridge
      {lat: 37.8981, lng: -122.6204, elevFt: 420}, // Steep Ravine Redwoods
      {lat: 37.8998, lng: -122.6428, elevFt: 18}, // Stinson Beach Cove
    ],
    7.4,
    12
  );

  const presidioGolf = interpolatePath(
    [
      {lat: 37.7889, lng: -122.4609, elevFt: 195}, // Clubhouse First Tee
      {lat: 37.7918, lng: -122.4648, elevFt: 280}, // Cypress Ridge Fairway
      {lat: 37.7942, lng: -122.4694, elevFt: 335}, // Eucalyptus Back Nine Crest
      {lat: 37.7903, lng: -122.4731, elevFt: 225}, // Hole 14 Canyon
      {lat: 37.7889, lng: -122.4609, elevFt: 195}, // 18th Green Clubhouse
    ],
    5.8,
    12
  );

  const coastDrive = interpolatePath(
    [
      {lat: 37.7785, lng: -122.5138, elevFt: 22}, // Ocean Beach Cliff House
      {lat: 37.6552, lng: -122.4956, elevFt: 190}, // Pacifica Pier Bluff
      {lat: 37.5753, lng: -122.5171, elevFt: 420}, // Devils Slide Overlook
      {lat: 37.4636, lng: -122.4286, elevFt: 65}, // Half Moon Bay Harbor
      {lat: 37.3818, lng: -122.2869, elevFt: 1740}, // Skyline Ridge Summit
      {lat: 37.4299, lng: -122.2539, elevFt: 380}, // Woodside Cafe Stop
    ],
    46.5,
    12
  );

  const bayBoat = interpolatePath(
    [
      {lat: 37.8591, lng: -122.4781, elevFt: 2}, // Sausalito Marina
      {lat: 37.8492, lng: -122.4442, elevFt: 2}, // Raccoon Strait
      {lat: 37.8615, lng: -122.4326, elevFt: 2}, // Angel Island Ayala Cove
      {lat: 37.8269, lng: -122.4227, elevFt: 2}, // Alcatraz Channel
      {lat: 37.8089, lng: -122.4481, elevFt: 2}, // Crissy Field Waterfront
      {lat: 37.8591, lng: -122.4781, elevFt: 2}, // Return Sausalito
    ],
    14.2,
    12
  );

  const alpineSki = interpolatePath(
    [
      {lat: 39.1969, lng: -120.2358, elevFt: 6220}, // Olympic Valley Base Lodge
      {lat: 39.1922, lng: -120.2586, elevFt: 8200}, // High Camp Upper Bowl
      {lat: 39.1856, lng: -120.2731, elevFt: 8890}, // Siberia Ridge Crest
      {lat: 39.1904, lng: -120.2539, elevFt: 7620}, // Shirley Lake Trees
      {lat: 39.1969, lng: -120.2358, elevFt: 6220}, // Base Apres Lounge
    ],
    16.8,
    12
  );

  const crissyRun = interpolatePath(
    [
      {lat: 37.8045, lng: -122.4648, elevFt: 14}, // Crissy Field East Beach
      {lat: 37.8087, lng: -122.4754, elevFt: 28}, // Hopper's Hands Fort Point
      {lat: 37.8049, lng: -122.4486, elevFt: 22}, // Marina Green Path
      {lat: 37.8068, lng: -122.4319, elevFt: 45}, // Aquatic Park Bluff
      {lat: 37.8045, lng: -122.4648, elevFt: 14}, // Finish East Beach
    ],
    6.2,
    12
  );

  return [
    {
      id: 'dipsea-stinson-hike',
      name: 'Dipsea Steps & Steep Ravine Hike',
      activityType: 'Hiking',
      region: 'Marin',
      meetupSpot: 'Old Mill Park Trailhead, Mill Valley',
      distanceMi: 7.4,
      elevationGainFt: 1620,
      estimatedDurationMin: 185,
      difficulty: 'Climbing Loop',
      description:
        'Weekend crew redwood hike climbing Cardiac Ridge through coastal fog and dropping down Steep Ravine ladders to Stinson Beach coffee.',
      coverImage: '/src/assets/images/route_skyline_redwoods_1797142448184.jpg',
      waypoints: [
        {label: 'Old Mill Park', lat: 37.9061, lng: -122.5449},
        {label: 'Cardiac Ridge', lat: 37.9015, lng: -122.5892},
        {label: 'Stinson Beach', lat: 37.8998, lng: -122.6428},
      ],
      path: dipseaHike.path,
      elevationProfile: dipseaHike.elevationProfile,
      createdAt: '2026-10-12T15:00:00Z',
      createdBy: 'Maya Lin',
    },
    {
      id: 'presidio-golf-18-loop',
      name: 'Presidio Cypress 18-Hole Walking Round',
      activityType: 'Golf',
      region: 'San Francisco',
      meetupSpot: 'Presidio Golf Clubhouse Patio',
      distanceMi: 5.8,
      elevationGainFt: 740,
      estimatedDurationMin: 245,
      difficulty: 'Steady Tempo',
      description:
        'Sunday morning foursome walking all 18 hills through cypress and eucalyptus groves—great steps, fresh air, and post-round lunch together.',
      coverImage: '/src/assets/images/bay_area_hero_ride_1797142446172.jpg',
      waypoints: [
        {label: 'Clubhouse Tee 1', lat: 37.7889, lng: -122.4609},
        {label: 'Back Nine Crest', lat: 37.7942, lng: -122.4694},
        {label: '18th Green', lat: 37.7889, lng: -122.4609},
      ],
      path: presidioGolf.path,
      elevationProfile: presidioGolf.elevationProfile,
      createdAt: '2026-10-18T15:00:00Z',
      createdBy: 'Noah Foster',
    },
    {
      id: 'highway-1-devils-slide-drive',
      name: 'Highway 1 Coast & Skyline Scenic Drive',
      activityType: 'Driving',
      region: 'Peninsula',
      meetupSpot: 'Ocean Beach Cliff House Turnout',
      distanceMi: 46.5,
      elevationGainFt: 2480,
      estimatedDurationMin: 118,
      difficulty: 'Coastal Roll',
      description:
        'Golden-hour coastal caravan south past Pacifica and Devils Slide to Half Moon Bay Harbor, climbing Skyline Ridge for dinner in Woodside.',
      coverImage: '/src/assets/images/route_marin_headlands_1797142446048.jpg',
      waypoints: [
        {label: 'Ocean Beach', lat: 37.7785, lng: -122.5138},
        {label: 'Devils Slide', lat: 37.5753, lng: -122.5171},
        {label: 'Woodside Cafe', lat: 37.4299, lng: -122.2539},
      ],
      path: coastDrive.path,
      elevationProfile: coastDrive.elevationProfile,
      createdAt: '2026-10-22T15:00:00Z',
      createdBy: 'Carlos Mendoza',
    },
    {
      id: 'sausalito-angel-island-boat',
      name: 'Sausalito & Angel Island Bay Sail Loop',
      activityType: 'Boating',
      region: 'Marin',
      meetupSpot: 'Sausalito Yacht Harbor Dock B',
      distanceMi: 14.2,
      elevationGainFt: 0,
      estimatedDurationMin: 165,
      difficulty: 'Coastal Roll',
      description:
        'Weekend Bay crossing through Raccoon Strait around Angel Island Ayala Cove and past Alcatraz before afternoon breeze on the water.',
      coverImage: '/src/assets/images/bay_area_hero_ride_1797142446172.jpg',
      waypoints: [
        {label: 'Sausalito Dock', lat: 37.8591, lng: -122.4781},
        {label: 'Ayala Cove', lat: 37.8615, lng: -122.4326},
        {label: 'Alcatraz Channel', lat: 37.8269, lng: -122.4227},
      ],
      path: bayBoat.path,
      elevationProfile: bayBoat.elevationProfile,
      createdAt: '2026-10-26T15:00:00Z',
      createdBy: 'Liam OConnor',
    },
    {
      id: 'tahoe-alpine-ski-run',
      name: 'Sierra Ridge Morning Ski Carpool Loop',
      activityType: 'Skiing',
      region: 'East Bay',
      meetupSpot: 'Olympic Valley Base Plaza',
      distanceMi: 16.8,
      elevationGainFt: 6240,
      estimatedDurationMin: 210,
      difficulty: 'Climbing Loop',
      description:
        'Weekend crew snow escape carving Siberia Ridge and Shirley Lake bowls with high-altitude heart-rate recovery checks back at the lodge.',
      coverImage: '/src/assets/images/route_marin_headlands_1797142446048.jpg',
      waypoints: [
        {label: 'Base Lodge', lat: 39.1969, lng: -120.2358},
        {label: 'Siberia Crest', lat: 39.1856, lng: -120.2731},
        {label: 'Shirley Lake', lat: 39.1904, lng: -120.2539},
      ],
      path: alpineSki.path,
      elevationProfile: alpineSki.elevationProfile,
      createdAt: '2026-11-02T15:00:00Z',
      createdBy: 'Sofia Moreau',
    },
    {
      id: 'crissy-field-waterfront-5k',
      name: 'Crissy Field & Fort Point Social 10K',
      activityType: 'Running',
      region: 'San Francisco',
      meetupSpot: 'Crissy Field Warming Hut Lawn',
      distanceMi: 6.2,
      elevationGainFt: 240,
      estimatedDurationMin: 56,
      difficulty: 'Steady Tempo',
      description:
        'Friendly conversational waterfront out-and-back under the Golden Gate to Fort Point and Aquatic Park, ending with warm pastries.',
      coverImage: '/src/assets/images/bay_area_hero_ride_1797142446172.jpg',
      waypoints: [
        {label: 'Warming Hut', lat: 37.8045, lng: -122.4648},
        {label: 'Fort Point', lat: 37.8087, lng: -122.4754},
        {label: 'Aquatic Park', lat: 37.8068, lng: -122.4319},
      ],
      path: crissyRun.path,
      elevationProfile: crissyRun.elevationProfile,
      createdAt: '2026-11-05T15:00:00Z',
      createdBy: 'Chloe Nguyen',
    },
  ];
}

const FIRST_NAMES = [
  'Marcus', 'Elena', 'Devon', 'Priya', 'Liam', 'Hannah', 'Carlos', 'Maya', 'Noah', 'Chloe',
  'Ethan', 'Sofia', 'Lucas', 'Aria', 'Jordan', 'Nadia', 'Kenji', 'Claire', 'Mateo', 'Zoe',
  'Ryan', 'Isabella', 'Tyler', 'Sienna', 'Gabriel', 'Tessa', 'Owen', 'Camila', 'Dylan', 'Leah',
  'Victor', 'Rachel', 'Austin', 'Keiko', 'Caleb', 'Monica', 'Andre', 'Lauren', 'Julian', 'Mei',
  'Sam', 'Olivia', 'Evan', 'Naomi', 'Derek', 'Audrey', 'Trevor', 'Gemma', 'Grant', 'Ananya',
];

const LAST_NAMES = [
  'Chen', 'Alvarez', 'Brooks', 'Patel', 'OConnor', 'Kim', 'Mendoza', 'Lin', 'Foster', 'Nguyen',
  'Sato', 'Moreau', 'Rossi', 'Kowalski', 'Bennett', 'Takahashi', 'Vargas', 'Sullivan', 'Gupta', 'Park',
  'Miller', 'Torres', 'Yamamoto', 'Hayes', 'Rivera', 'Wallace', 'Cho', 'Diaz', 'Mercer', 'Shah',
  'Jensen', 'Cruz', 'Tanaka', 'Coleman', 'Reyes', 'Bauer', 'Ito', 'Gomez', 'Reed', 'Wu',
  'Castillo', 'Warren', 'Nakamura', 'Price', 'Morales', 'Hart', 'Kulkarni', 'Silva', 'Webb', 'Zhao',
];

const BAY_CITIES = [
  'San Francisco', 'Mill Valley', 'Palo Alto', 'Berkeley', 'Sausalito',
  'Burlingame', 'Walnut Creek', 'Oakland', 'Menlo Park', 'Redwood City',
  'San Mateo', 'Cupertino', 'Mountain View', 'Larkspur', 'Lafayette',
];

const BIKES = [
  'Specialized Tarmac SL8', 'Cervélo Caledonia-5', 'Trek Domane SLR', 'Canyon Ultimate CF',
  'Cannondale SuperSix EVO', 'Pinarello Dogma F', 'Giant Defy Advanced', 'BMC Roadmachine',
  'Santa Cruz Stigmata', 'Factor Ostro VAM',
];

const PACE_GROUPS: PaceGroup[] = [
  'A-Peloton (18+ mph)',
  'B-Tempo (15-17 mph)',
  'C-Social (12-14 mph)',
];

const SPORT_ROTATION: ActivityType[] = [
  'Cycling',
  'Hiking',
  'Golf',
  'Running',
  'Cycling',
  'Skiing',
  'Boating',
  'Driving',
  'Hiking',
  'Other Sport',
];

const SPORT_GEAR_BY_ACTIVITY: Record<ActivityType, string[]> = {
  Cycling: BIKES,
  Hiking: ['Salomon X Ultra 4 + Poles', 'Hoka Speedgoat 5 Trail', 'Altra Lone Peak 8'],
  Golf: ['Titleist Walk Bag · 14 Clubs', 'Ping Hoofer Lite Carry', 'Callaway Sunday Bag'],
  Running: ['Asics Superblast 2', 'Hoka Clifton 9', 'Nike Pegasus Trail'],
  Skiing: ['Salomon QST 98 Alpine', 'Atomic Bent 100 All-Mtn', 'Rossignol Experience 86'],
  Boating: ['J/24 Harbor Day Sail', '22ft Bay Cruiser Crew', 'Sea Kayak Touring 17ft'],
  Driving: ['Electric Crossover Touring', 'Sport Sedan Coastal GT', 'All-Wheel Gravel Wagon'],
  'Other Sport': ['Multi-Sport Outdoor Kit', 'Pickleball & Trail Kit', 'Apple Watch Ultra 2'],
};

export function inferSeedFavoriteSport(index: number): ActivityType {
  return SPORT_ROTATION[index % SPORT_ROTATION.length];
}

export function buildSeedRiders(): RiderMember[] {
  const riders: RiderMember[] = [];
  for (let i = 0; i < 100; i++) {
    const first = FIRST_NAMES[i % FIRST_NAMES.length];
    const last = LAST_NAMES[(i * 7 + Math.floor(i / 50) * 13) % LAST_NAMES.length];
    const name = `${first} ${last}`;
    const initials = `${first[0]}${last[0]}`;
    const tierIdx = i % 10 < 3 ? 0 : i % 10 < 7 ? 1 : 2;
    const paceGroup = PACE_GROUPS[tierIdx];
    const favoriteSport = inferSeedFavoriteSport(i);
    const gearChoices = SPORT_GEAR_BY_ACTIVITY[favoriteSport];

    // Deterministic varied season totals across 100 crew members
    const ridesAttended = Math.max(4, 24 - Math.floor((i * 19) / 100) + ((i * 3) % 5));
    const avgMiPerRide = 26.1 + ((i * 7) % 36) / 10;
    const avgElevPerRide = 1650 + ((i * 173) % 1250);
    const totalDistanceMi = Number((ridesAttended * avgMiPerRide).toFixed(1));
    const totalElevationFt = Math.round(ridesAttended * avgElevPerRide);
    const bestAvgMph = Number(
      (tierIdx === 0 ? 18.2 + (i % 9) * 0.3 : tierIdx === 1 ? 15.4 + (i % 8) * 0.25 : 12.8 + (i % 7) * 0.2).toFixed(1)
    );
    const saturdayStreak = Math.max(1, (ridesAttended % 11) + 1);

    riders.push({
      id: `rider-${String(i + 1).padStart(3, '0')}`,
      name,
      initials,
      city: BAY_CITIES[i % BAY_CITIES.length],
      paceGroup,
      favoriteSport,
      bike: gearChoices[i % gearChoices.length],
      totalDistanceMi,
      totalElevationFt,
      ridesAttended,
      bestAvgMph,
      saturdayStreak,
      joinedYear: 2022 + (i % 5),
    });
  }
  return riders;
}

function attachSeedBiometrics(
  profile: ElevationSample[],
  baseHr: number,
  maxHr: number,
  sys: number,
  dia: number,
  sourceLabel: string
): {
  elevationProfile: ElevationSample[];
  biometricSamples: BiometricSample[];
} {
  const minElev = Math.min(...profile.map((p) => p.elevationFt));
  const maxElev = Math.max(...profile.map((p) => p.elevationFt), minElev + 1);
  const enriched = profile.map((p) => {
    const ratio = (p.elevationFt - minElev) / (maxElev - minElev);
    const hr = Math.round(baseHr - 10 + ratio * (maxHr - (baseHr - 10)));
    return {
      ...p,
      heartRateBpm: Math.max(58, Math.min(205, hr)),
    };
  });

  const sampleIndices = [
    0,
    Math.floor((enriched.length - 1) * 0.35),
    Math.floor((enriched.length - 1) * 0.65),
    enriched.length - 1,
  ].filter((idx, i, arr) => idx >= 0 && arr.indexOf(idx) === i);

  const notes = [
    'Warm-up check-in',
    'Mid-route elevation push',
    'Peak ridge & pace check',
    'Cool-down post-session BP',
  ];

  const biometricSamples: BiometricSample[] = sampleIndices.map((idx, nIdx) => {
    const pt = enriched[idx];
    const isStartOrEnd = nIdx === 0 || nIdx === sampleIndices.length - 1;
    return {
      timestamp: `2026-11-15T0${8 + nIdx}:15:00.000Z`,
      lat: pt.lat,
      lng: pt.lng,
      elevationFt: pt.elevationFt,
      distanceMi: pt.distanceMi,
      heartRateBpm: pt.heartRateBpm,
      ...(isStartOrEnd
        ? {
            systolicMmHg: nIdx === 0 ? sys : Math.max(98, sys - 4),
            diastolicMmHg: nIdx === 0 ? dia : Math.max(60, dia - 2),
          }
        : {}),
      source: sourceLabel,
      note: notes[nIdx] ?? 'Wearable sample',
    };
  });

  return {elevationProfile: enriched, biometricSamples};
}

export function buildMultiSportSeedEvents(
  routes: CyclingRoute[],
  riders: RiderMember[]
): RideEvent[] {
  const specs: Array<{
    routeId: string;
    date: string;
    startTime: string;
    activityType: ActivityType;
    riderCount: number;
    durationMin: number;
    avgHr: number;
    maxHr: number;
    sys: number;
    dia: number;
    wellness: WellnessCheckIn;
    notes: string;
    source: string;
  }> = [
    {
      routeId: 'dipsea-stinson-hike',
      date: '2026-12-06',
      startTime: '08:00 AM',
      activityType: 'Hiking',
      riderCount: 14,
      durationMin: 185,
      avgHr: 126,
      maxHr: 158,
      sys: 118,
      dia: 75,
      wellness: {
        stressReset: 5,
        joyScore: 5,
        mondayReadiness: 5,
        note: 'Redwoods quieted all the Friday work noise—ready for Monday.',
      },
      notes: '14 crew members hiked Old Mill Park over Cardiac Ridge to Stinson Beach for lunch & post-hike blood pressure check.',
      source: 'Apple Watch Ultra 2 + Omron',
    },
    {
      routeId: 'presidio-golf-18-loop',
      date: '2026-11-29',
      startTime: '07:45 AM',
      activityType: 'Golf',
      riderCount: 8,
      durationMin: 245,
      avgHr: 104,
      maxHr: 132,
      sys: 116,
      dia: 74,
      wellness: {
        stressReset: 5,
        joyScore: 5,
        mondayReadiness: 4,
        note: 'Walking 5.8 miles with two foursomes dropped post-round BP by 4 mmHg.',
      },
      notes: 'Two walking foursomes through cypress fairways—steady outdoor steps, great laughs, zero carts.',
      source: 'Apple Watch + Wrist BP',
    },
    {
      routeId: 'highway-1-devils-slide-drive',
      date: '2026-11-22',
      startTime: '09:30 AM',
      activityType: 'Driving',
      riderCount: 9,
      durationMin: 118,
      avgHr: 74,
      maxHr: 88,
      sys: 114,
      dia: 72,
      wellness: {
        stressReset: 4,
        joyScore: 5,
        mondayReadiness: 5,
        note: 'Pacific ocean air and coastal viewpoints reset the whole week.',
      },
      notes: 'Weekend coastal group drive to Half Moon Bay Harbor and Skyline Ridge cafe stop.',
      source: 'Omron Wrist Cuff',
    },
    {
      routeId: 'sausalito-angel-island-boat',
      date: '2026-11-15',
      startTime: '10:00 AM',
      activityType: 'Boating',
      riderCount: 7,
      durationMin: 165,
      avgHr: 96,
      maxHr: 128,
      sys: 117,
      dia: 76,
      wellness: {
        stressReset: 5,
        joyScore: 5,
        mondayReadiness: 5,
        note: 'Sailing Raccoon Strait feels like a full 48-hour vacation in one afternoon.',
      },
      notes: 'Steady 14-knot afternoon breeze past Angel Island Ayala Cove and Alcatraz channel.',
      source: 'Garmin Quatix 7',
    },
    {
      routeId: 'tahoe-alpine-ski-run',
      date: '2026-11-08',
      startTime: '08:15 AM',
      activityType: 'Skiing',
      riderCount: 11,
      durationMin: 210,
      avgHr: 138,
      maxHr: 169,
      sys: 124,
      dia: 78,
      wellness: {
        stressReset: 5,
        joyScore: 5,
        mondayReadiness: 4,
        note: 'Bluebird altitude laps + cozy lodge cocoa with the crew.',
      },
      notes: 'Morning snow carpool up to Siberia Crest and Shirley Lake bowls before cruising down.',
      source: 'Garmin + Apple Watch',
    },
    {
      routeId: 'crissy-field-waterfront-5k',
      date: '2026-11-01',
      startTime: '08:00 AM',
      activityType: 'Running',
      riderCount: 19,
      durationMin: 56,
      avgHr: 146,
      maxHr: 171,
      sys: 115,
      dia: 73,
      wellness: {
        stressReset: 4,
        joyScore: 5,
        mondayReadiness: 5,
        note: 'Easy conversational waterfront pace + Tartine pastry cooldown.',
      },
      notes: '19 weekend teammates jogging from Crissy Field East Beach under the Golden Gate to Fort Point.',
      source: 'Apple Watch Series 10',
    },
  ];

  const out: RideEvent[] = [];
  for (const spec of specs) {
    const route = routes.find((r) => r.id === spec.routeId);
    if (!route) continue;
    const attendees = riders.slice(0, spec.riderCount).map((r) => r.id);
    const bio = attachSeedBiometrics(
      route.elevationProfile,
      spec.avgHr,
      spec.maxHr,
      spec.sys,
      spec.dia,
      spec.source
    );
    const avgSpeedMph = Number(
      (route.distanceMi / (spec.durationMin / 60)).toFixed(1)
    );
    out.push({
      id: `${spec.date}-${route.id}`,
      title: `${route.name} — ${spec.activityType}`,
      activityType: spec.activityType,
      date: spec.date,
      startTime: spec.startTime,
      region: route.region,
      routeId: route.id,
      routeName: route.name,
      distanceMi: route.distanceMi,
      elevationGainFt: route.elevationGainFt,
      durationMin: spec.durationMin,
      avgSpeedMph,
      riderCount: spec.riderCount,
      attendeeIds: attendees,
      topClimbers: [],
      notes: spec.notes,
      path: route.path,
      elevationProfile: bio.elevationProfile,
      avgHeartRateBpm: spec.avgHr,
      maxHeartRateBpm: spec.maxHr,
      avgSystolicMmHg: spec.sys,
      avgDiastolicMmHg: spec.dia,
      biometricSamples: bio.biometricSamples,
      wellnessCheckIn: spec.wellness,
      coverImage: route.coverImage,
      status: 'completed',
      recordedBy: route.createdBy,
    });
  }
  return out;
}

export function buildSeedEvents(routes: CyclingRoute[], riders: RiderMember[]): RideEvent[] {
  const saturdays = [
    {date: '2026-12-19', status: 'upcoming' as const, routeIdx: 0, count: 64, notes: 'Upcoming Saturday peloton! Meet at 7:30 AM sharp by Sausalito Ferry Pier. Coffee stop in Mill Valley.'},
    {date: '2026-12-12', status: 'completed' as const, routeIdx: 1, count: 78, notes: 'Crisp winter redwood morning on Old La Honda. Zero fog on Skyline and fast paceline on Kings Mountain.'},
    {date: '2026-12-05', status: 'completed' as const, routeIdx: 0, count: 84, notes: 'Golden Gate morning inversion layer at Hawk Hill! 84 riders rolled out across A, B, and C pace groups.'},
    {date: '2026-11-28', status: 'completed' as const, routeIdx: 4, count: 91, notes: 'Post-Thanksgiving burn across Golden Gate Bridge and Paradise Drive. Espresso stop in Tiburon.'},
    {date: '2026-11-21', status: 'completed' as const, routeIdx: 3, count: 73, notes: 'Clear visibility across the entire Bay from Grizzly Peak Boulevard after Friday rain.'},
    {date: '2026-11-14', status: 'completed' as const, routeIdx: 2, count: 88, notes: 'Smooth tempo morning on Sawyer Camp and Crystal Springs Dam with strong B-group rotation.'},
    {date: '2026-11-07', status: 'completed' as const, routeIdx: 5, count: 69, notes: 'Warm East Bay morning spin through Alamo and Diablo North Gate foothills.'},
    {date: '2026-10-31', status: 'completed' as const, routeIdx: 0, count: 82, notes: 'Halloween coastal loop over Conzelman Road before dropping down to Rodeo Beach.'},
    {date: '2026-10-24', status: 'completed' as const, routeIdx: 1, count: 76, notes: 'Redwood canopy climb up Old La Honda and Skeggs Point overlook.'},
    {date: '2026-10-17', status: 'completed' as const, routeIdx: 4, count: 94, notes: 'Peak October turnout with 94 riders rolling through Crissy Field and Tiburon.'},
    {date: '2026-10-10', status: 'completed' as const, routeIdx: 3, count: 71, notes: 'Steep Tunnel Road intervals followed by Wildcat Canyon descent.'},
    {date: '2026-10-03', status: 'completed' as const, routeIdx: 2, count: 85, notes: 'Brisk morning roll past Crystal Springs Reservoir and Hillsborough.'},
  ];

  const cyclingEvents: RideEvent[] = saturdays.map((sat, idx) => {
    const route = routes[sat.routeIdx];
    const attendees = riders.slice(0, sat.count).map((r) => r.id);
    const topClimbers = riders.slice(idx % 5, (idx % 5) + 3).map((r, cIdx) => ({
      riderId: r.id,
      name: r.name,
      elevationFt: route.elevationGainFt + cIdx * 35,
      avgMph: Number((17.8 - cIdx * 0.6).toFixed(1)),
    }));

    const distJitter = idx === 0 ? 0 : ((idx % 3) - 1) * 0.3;
    const distanceMi = Number((route.distanceMi + distJitter).toFixed(1));
    const durationMin = route.estimatedDurationMin + (idx % 4) * 3 - 4;
    const avgSpeedMph = Number((distanceMi / (durationMin / 60)).toFixed(1));
    const isCompleted = sat.status === 'completed';
    const bio = isCompleted
      ? attachSeedBiometrics(
          route.elevationProfile,
          139 + (idx % 8),
          172 + (idx % 7),
          119 - (idx % 4),
          76 - (idx % 3),
          'BLE Chest Strap + Apple Watch'
        )
      : null;

    return {
      id: `${sat.date}-${route.id}`,
      title: `${route.name} — Weekend Ride`,
      activityType: 'Cycling',
      date: sat.date,
      startTime: '07:30 AM',
      region: route.region as BayAreaRegion,
      routeId: route.id,
      routeName: route.name,
      distanceMi,
      elevationGainFt: route.elevationGainFt,
      durationMin,
      avgSpeedMph,
      riderCount: sat.count,
      attendeeIds: attendees,
      topClimbers,
      notes: sat.notes,
      path: route.path,
      elevationProfile: bio ? bio.elevationProfile : route.elevationProfile,
      ...(isCompleted && bio
        ? {
            avgHeartRateBpm: 139 + (idx % 8),
            maxHeartRateBpm: 172 + (idx % 7),
            avgSystolicMmHg: 119 - (idx % 4),
            avgDiastolicMmHg: 76 - (idx % 3),
            biometricSamples: bio.biometricSamples,
            wellnessCheckIn: {
              stressReset: 5,
              joyScore: idx % 2 === 0 ? 5 : 4,
              mondayReadiness: 5,
              note: 'Strong Saturday crew climb followed by espresso & social recovery.',
            },
          }
        : {}),
      coverImage: route.coverImage,
      status: sat.status,
      recordedBy: riders[idx % 8].name,
    };
  });

  return [...cyclingEvents, ...buildMultiSportSeedEvents(routes, riders)];
}
