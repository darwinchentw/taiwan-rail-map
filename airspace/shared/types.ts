export type AircraftCategory =
  | 'widebody'
  | 'narrowbody'
  | 'turboprop'
  | 'commuter'
  | 'helicopter'
  | 'military'
  | 'other';

export interface Aircraft {
  hex: string;
  callsign: string;

  flightNo: string | null;
  registration: string | null;
  lat: number;
  lon: number;
  altMeters: number;
  onGround: boolean;
  speedMps: number;
  trackDeg: number;
  verticalRateFpm: number;
  aircraftType: string | null;
  category: AircraftCategory;

  positionAgeSec: number;
  /** When the position was recorded (epoch ms, Worker clock). Absent from older Workers. */
  positionAt?: number;
  airlineIcao: string | null;
  airlineIata: string | null;
  airlineZh: string | null;
  airlineEn: string | null;
  airlineColor: string | null;
  originIata: string | null;
  originCityZh: string | null;
  originCityEn: string | null;
  destIata: string | null;
  destCityZh: string | null;
  destCityEn: string | null;
  terminal: string | null;
  gate: string | null;
  scheduledTime: string | null;
  estimatedTime: string | null;
  statusZh: string | null;
  statusEn: string | null;

  timeKind: 'departure' | 'arrival' | null;
}

export type DataSource = 'live' | 'tdx' | 'mock' | 'unavailable';

export interface FlightsResponse {
  generatedAt: number;
  /** When the Worker sent this reply (epoch ms). generatedAt and the positions can be older: they come from short caches. */
  servedAt?: number;
  adsbSource: DataSource;
  fidsSource: DataSource;
  aircraft: Aircraft[];
}

export interface FidsEntry {
  flightNo: string;
  airlineIata: string;
  airlineZh: string | null;
  airlineEn: string | null;
  direction: 'departure' | 'arrival';

  airport: string;

  otherIata: string;
  otherCityZh: string | null;
  otherCityEn: string | null;
  scheduledTime: string | null;
  estimatedTime: string | null;
  actualTime: string | null;
  terminal: string | null;
  gate: string | null;
  statusZh: string | null;
  statusEn: string | null;
  isCargo: boolean;
}

export interface FidsResponse {
  generatedAt: number;
  source: DataSource;
  airport: string;
  departures: FidsEntry[];
  arrivals: FidsEntry[];
}

export interface Runway {
  ident: string;
  headingDeg: number;
  lengthM: number;
}

export interface AirportInfo {
  iata: string;
  icao: string;
  nameZh: string;
  nameEn: string;
  cityZh: string;
  cityEn: string;
  lat: number;
  lon: number;
  elevationM: number;
  tier: 'major' | 'domestic' | 'regional';
  runways: Runway[];
}
