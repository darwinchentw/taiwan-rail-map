// Reference tables: airlines, airports outside Taiwan, aircraft type categories,
// flight-number normalisation and FIDS status translation.

import type { AircraftCategory, AirportInfo } from './types';
import airportsJson from './airports-tw.json';

export const TW_AIRPORTS: AirportInfo[] = airportsJson as AirportInfo[];
export const TW_AIRPORT_BY_IATA: Record<string, AirportInfo> = Object.fromEntries(
  TW_AIRPORTS.map((a) => [a.iata, a]),
);

export interface AirlineRef {
  iata: string;
  icao: string;
  zh: string;
  en: string;
  color: string;
}

// prettier-ignore
const AIRLINES: AirlineRef[] = [
  // Taiwan carriers
  { iata: 'CI', icao: 'CAL', zh: '中華航空', en: 'China Airlines', color: '#D9488F' },
  { iata: 'BR', icao: 'EVA', zh: '長榮航空', en: 'EVA Air', color: '#2E9E5B' },
  { iata: 'JX', icao: 'SJX', zh: '星宇航空', en: 'STARLUX Airlines', color: '#C9A86A' },
  { iata: 'AE', icao: 'MDA', zh: '華信航空', en: 'Mandarin Airlines', color: '#3D6FD1' },
  { iata: 'B7', icao: 'UIA', zh: '立榮航空', en: 'UNI Air', color: '#36B37E' },
  { iata: 'IT', icao: 'TTW', zh: '台灣虎航', en: 'Tigerair Taiwan', color: '#F5A623' },
  { iata: 'DA', icao: 'DAC', zh: '德安航空', en: 'Daily Air', color: '#4FA3E0' },
  // Regional / international
  { iata: 'CX', icao: 'CPA', zh: '國泰航空', en: 'Cathay Pacific', color: '#1E8C80' },
  { iata: 'UO', icao: 'HKE', zh: '香港快運', en: 'HK Express', color: '#B05FC9' },
  { iata: 'HX', icao: 'CRK', zh: '香港航空', en: 'Hong Kong Airlines', color: '#D8413A' },
  { iata: 'NX', icao: 'AMU', zh: '澳門航空', en: 'Air Macau', color: '#3E7DC8' },
  { iata: 'JL', icao: 'JAL', zh: '日本航空', en: 'Japan Airlines', color: '#E0393E' },
  { iata: 'NH', icao: 'ANA', zh: '全日空', en: 'All Nippon Airways', color: '#3D6FD1' },
  { iata: 'MM', icao: 'APJ', zh: '樂桃航空', en: 'Peach Aviation', color: '#E25CA4' },
  { iata: 'GK', icao: 'JJP', zh: '捷星日本', en: 'Jetstar Japan', color: '#FF8A2B' },
  { iata: '7G', icao: 'SFJ', zh: '星悅航空', en: 'StarFlyer', color: '#9AA0A6' },
  { iata: 'KE', icao: 'KAL', zh: '大韓航空', en: 'Korean Air', color: '#5BA8E0' },
  { iata: 'OZ', icao: 'AAR', zh: '韓亞航空', en: 'Asiana Airlines', color: '#B4876A' },
  { iata: '7C', icao: 'JJA', zh: '濟州航空', en: 'Jeju Air', color: '#F07A2E' },
  { iata: 'LJ', icao: 'JNA', zh: '真航空', en: 'Jin Air', color: '#9BC53D' },
  { iata: 'TW', icao: 'TWB', zh: '德威航空', en: "T'way Air", color: '#E0393E' },
  { iata: 'MU', icao: 'CES', zh: '中國東方航空', en: 'China Eastern', color: '#3D6FD1' },
  { iata: 'CZ', icao: 'CSN', zh: '中國南方航空', en: 'China Southern', color: '#4FA3E0' },
  { iata: 'CA', icao: 'CCA', zh: '中國國際航空', en: 'Air China', color: '#E0393E' },
  { iata: 'MF', icao: 'CXA', zh: '廈門航空', en: 'XiamenAir', color: '#3D6FD1' },
  { iata: 'FM', icao: 'CSH', zh: '上海航空', en: 'Shanghai Airlines', color: '#E0393E' },
  { iata: 'SQ', icao: 'SIA', zh: '新加坡航空', en: 'Singapore Airlines', color: '#E8A33D' },
  { iata: 'TR', icao: 'TGW', zh: '酷航', en: 'Scoot', color: '#F5D323' },
  { iata: 'TG', icao: 'THA', zh: '泰國航空', en: 'Thai Airways', color: '#9B59B6' },
  { iata: 'FD', icao: 'AIQ', zh: '泰國亞洲航空', en: 'Thai AirAsia', color: '#E0393E' },
  { iata: 'AK', icao: 'AXM', zh: '亞洲航空', en: 'AirAsia', color: '#E0393E' },
  { iata: 'D7', icao: 'XAX', zh: '全亞洲航空', en: 'AirAsia X', color: '#E0393E' },
  { iata: 'MH', icao: 'MAS', zh: '馬來西亞航空', en: 'Malaysia Airlines', color: '#3D6FD1' },
  { iata: 'VN', icao: 'HVN', zh: '越南航空', en: 'Vietnam Airlines', color: '#2C9FA8' },
  { iata: 'VJ', icao: 'VJC', zh: '越捷航空', en: 'VietJet Air', color: '#E0393E' },
  { iata: 'PR', icao: 'PAL', zh: '菲律賓航空', en: 'Philippine Airlines', color: '#3D6FD1' },
  { iata: '5J', icao: 'CEB', zh: '宿霧太平洋航空', en: 'Cebu Pacific', color: '#F5D323' },
  { iata: 'Z2', icao: 'APG', zh: '菲律賓亞洲航空', en: 'Philippines AirAsia', color: '#E0393E' },
  { iata: 'GA', icao: 'GIA', zh: '印尼航空', en: 'Garuda Indonesia', color: '#2C9FA8' },
  { iata: 'EK', icao: 'UAE', zh: '阿聯酋航空', en: 'Emirates', color: '#D8413A' },
  { iata: 'QR', icao: 'QTR', zh: '卡達航空', en: 'Qatar Airways', color: '#8E3B5E' },
  { iata: 'EY', icao: 'ETD', zh: '阿提哈德航空', en: 'Etihad Airways', color: '#B4876A' },
  { iata: 'TK', icao: 'THY', zh: '土耳其航空', en: 'Turkish Airlines', color: '#D8413A' },
  { iata: 'KL', icao: 'KLM', zh: '荷蘭皇家航空', en: 'KLM', color: '#4FA3E0' },
  { iata: 'AF', icao: 'AFR', zh: '法國航空', en: 'Air France', color: '#3D6FD1' },
  { iata: 'LH', icao: 'DLH', zh: '德國漢莎航空', en: 'Lufthansa', color: '#F5C542' },
  { iata: 'BA', icao: 'BAW', zh: '英國航空', en: 'British Airways', color: '#3D6FD1' },
  { iata: 'UA', icao: 'UAL', zh: '聯合航空', en: 'United Airlines', color: '#3D6FD1' },
  { iata: 'DL', icao: 'DAL', zh: '達美航空', en: 'Delta Air Lines', color: '#D8413A' },
  { iata: 'AA', icao: 'AAL', zh: '美國航空', en: 'American Airlines', color: '#9AA0A6' },
  { iata: 'AS', icao: 'ASA', zh: '阿拉斯加航空', en: 'Alaska Airlines', color: '#2C9FA8' },
  { iata: 'AC', icao: 'ACA', zh: '加拿大航空', en: 'Air Canada', color: '#E0393E' },
  { iata: 'QF', icao: 'QFA', zh: '澳洲航空', en: 'Qantas', color: '#E0393E' },
  { iata: 'NZ', icao: 'ANZ', zh: '紐西蘭航空', en: 'Air New Zealand', color: '#9AA0A6' },
  { iata: 'FX', icao: 'FDX', zh: '聯邦快遞', en: 'FedEx Express', color: '#8E5BD6' },
  { iata: '5X', icao: 'UPS', zh: '優比速航空', en: 'UPS Airlines', color: '#B4876A' },
  { iata: 'K4', icao: 'CKS', zh: '卡利塔航空', en: 'Kalitta Air', color: '#D8413A' },
  { iata: '5Y', icao: 'GTI', zh: '亞特拉斯航空', en: 'Atlas Air', color: '#3D6FD1' },
  { iata: 'CV', icao: 'CLX', zh: '盧森堡貨航', en: 'Cargolux', color: '#E0393E' },
  { iata: 'PO', icao: 'PAC', zh: '極地航空', en: 'Polar Air Cargo', color: '#3D6FD1' },
  { iata: 'CK', icao: 'CKK', zh: '中國貨運航空', en: 'China Cargo Airlines', color: '#3D6FD1' },
  { iata: 'O3', icao: 'CSS', zh: '順豐航空', en: 'SF Airlines', color: '#2E2E2E' },
];

export const AIRLINE_BY_IATA: Record<string, AirlineRef> = Object.fromEntries(AIRLINES.map((a) => [a.iata, a]));
export const AIRLINE_BY_ICAO: Record<string, AirlineRef> = Object.fromEntries(AIRLINES.map((a) => [a.icao, a]));

// Airports outside Taiwan that commonly appear on TDX FIDS boards.
// prettier-ignore
const FOREIGN_AIRPORTS: [string, string, string][] = [
  ['NRT', '東京成田', 'Tokyo Narita'], ['HND', '東京羽田', 'Tokyo Haneda'], ['KIX', '大阪關西', 'Osaka Kansai'],
  ['NGO', '名古屋', 'Nagoya'], ['FUK', '福岡', 'Fukuoka'], ['CTS', '札幌', 'Sapporo'], ['OKA', '沖繩', 'Okinawa'],
  ['SDJ', '仙台', 'Sendai'], ['KMJ', '熊本', 'Kumamoto'], ['KOJ', '鹿兒島', 'Kagoshima'], ['HIJ', '廣島', 'Hiroshima'],
  ['OKJ', '岡山', 'Okayama'], ['TAK', '高松', 'Takamatsu'], ['KMQ', '小松', 'Komatsu'], ['ISG', '石垣', 'Ishigaki'],
  ['MYJ', '松山(日本)', 'Matsuyama'], ['KIJ', '新潟', 'Niigata'], ['HKD', '函館', 'Hakodate'], ['AOJ', '青森', 'Aomori'],
  ['ICN', '首爾仁川', 'Seoul Incheon'], ['GMP', '首爾金浦', 'Seoul Gimpo'], ['PUS', '釜山', 'Busan'], ['CJU', '濟州', 'Jeju'],
  ['TAE', '大邱', 'Daegu'], ['HKG', '香港', 'Hong Kong'], ['MFM', '澳門', 'Macau'],
  ['PVG', '上海浦東', 'Shanghai Pudong'], ['SHA', '上海虹橋', 'Shanghai Hongqiao'], ['PEK', '北京首都', 'Beijing Capital'],
  ['PKX', '北京大興', 'Beijing Daxing'], ['CAN', '廣州', 'Guangzhou'], ['SZX', '深圳', 'Shenzhen'], ['XMN', '廈門', 'Xiamen'],
  ['FOC', '福州', 'Fuzhou'], ['HGH', '杭州', 'Hangzhou'], ['NKG', '南京', 'Nanjing'], ['CTU', '成都', 'Chengdu'],
  ['TFU', '成都天府', 'Chengdu Tianfu'], ['CKG', '重慶', 'Chongqing'], ['WUH', '武漢', 'Wuhan'], ['TAO', '青島', 'Qingdao'],
  ['BKK', '曼谷', 'Bangkok'], ['DMK', '曼谷廊曼', 'Bangkok Don Mueang'], ['CNX', '清邁', 'Chiang Mai'], ['HKT', '普吉', 'Phuket'],
  ['SIN', '新加坡', 'Singapore'], ['KUL', '吉隆坡', 'Kuala Lumpur'], ['PEN', '檳城', 'Penang'], ['BKI', '亞庇', 'Kota Kinabalu'],
  ['MNL', '馬尼拉', 'Manila'], ['CEB', '宿霧', 'Cebu'], ['CRK', '克拉克', 'Clark'], ['SGN', '胡志明市', 'Ho Chi Minh City'],
  ['HAN', '河內', 'Hanoi'], ['DAD', '峴港', 'Da Nang'], ['CXR', '芽莊', 'Nha Trang'], ['PQC', '富國島', 'Phu Quoc'],
  ['CGK', '雅加達', 'Jakarta'], ['DPS', '峇里島', 'Bali'], ['SUB', '泗水', 'Surabaya'], ['PNH', '金邊', 'Phnom Penh'],
  ['RGN', '仰光', 'Yangon'], ['DEL', '德里', 'Delhi'], ['BOM', '孟買', 'Mumbai'], ['GUM', '關島', 'Guam'], ['ROR', '帛琉', 'Palau'],
  ['LAX', '洛杉磯', 'Los Angeles'], ['SFO', '舊金山', 'San Francisco'], ['SEA', '西雅圖', 'Seattle'], ['JFK', '紐約', 'New York JFK'],
  ['YVR', '溫哥華', 'Vancouver'], ['YYZ', '多倫多', 'Toronto'], ['ORD', '芝加哥', 'Chicago'], ['IAH', '休士頓', 'Houston'],
  ['ONT', '安大略', 'Ontario CA'], ['PHX', '鳳凰城', 'Phoenix'], ['DFW', '達拉斯', 'Dallas'], ['ANC', '安克拉治', 'Anchorage'],
  ['HNL', '檀香山', 'Honolulu'], ['LHR', '倫敦', 'London Heathrow'], ['CDG', '巴黎', 'Paris CDG'], ['AMS', '阿姆斯特丹', 'Amsterdam'],
  ['FRA', '法蘭克福', 'Frankfurt'], ['MUC', '慕尼黑', 'Munich'], ['VIE', '維也納', 'Vienna'], ['PRG', '布拉格', 'Prague'],
  ['MXP', '米蘭', 'Milan'], ['IST', '伊斯坦堡', 'Istanbul'], ['DXB', '杜拜', 'Dubai'], ['DOH', '杜哈', 'Doha'],
  ['AUH', '阿布達比', 'Abu Dhabi'], ['SYD', '雪梨', 'Sydney'], ['MEL', '墨爾本', 'Melbourne'], ['BNE', '布里斯本', 'Brisbane'],
  ['AKL', '奧克蘭', 'Auckland'], ['LUX', '盧森堡', 'Luxembourg'],
];

export const CITY_BY_IATA: Record<string, { zh: string; en: string }> = {
  ...Object.fromEntries(FOREIGN_AIRPORTS.map(([c, zh, en]) => [c, { zh, en }])),
  ...Object.fromEntries(TW_AIRPORTS.map((a) => [a.iata, { zh: a.cityZh, en: a.cityEn }])),
};

// ---------------------------------------------------------------- flight numbers

/** Strip leading zeros from the numeric part, keep an optional trailing letter suffix. */
export function normalizeNumber(num: string): string {
  const m = /^0*(\d+)([A-Z]?)$/.exec(num.trim().toUpperCase());
  if (!m) return num.trim().toUpperCase();
  return m[1] + m[2];
}

/**
 * ADS-B callsign ("CAL101", "DAC7511", "EVA0198") → IATA-style flight number ("CI101", "DA7511", "BR198").
 * Returns null for registrations / unknown formats.
 */
export function callsignToFlightNo(callsign: string): { flightNo: string; icao: string; iata: string | null } | null {
  const cs = callsign.trim().toUpperCase();
  const m = /^([A-Z]{3})(\d{1,4}[A-Z]?)$/.exec(cs);
  if (!m) return null;
  const icao = m[1];
  const airline = AIRLINE_BY_ICAO[icao];
  const num = normalizeNumber(m[2]);
  if (!airline) return { flightNo: icao + num, icao, iata: null };
  return { flightNo: airline.iata + num, icao, iata: airline.iata };
}

/** TDX FIDS AirlineID + FlightNumber ("CI", "0101" or "CI0101") → "CI101". */
export function fidsFlightNo(airlineId: string, flightNumber: string): string {
  const al = airlineId.trim().toUpperCase();
  let fn = String(flightNumber).trim().toUpperCase().replace(/\s+/g, '');
  if (fn.startsWith(al)) fn = fn.slice(al.length);
  return al + normalizeNumber(fn);
}

// ---------------------------------------------------------------- aircraft categories

const WIDE = /^(B74|B76|B77|B78|A30|A31[0]|A33|A34|A35|A38|MD11|IL96|B77W|A359|A35K)/;
const NARROW = /^(A31[89]|A32|A2[01]N|A19N|B73|B3[789]M|BCS|A22|E1[79]|E2|E75|C919|MD8|MD9|B71|B752|B753)/;
const TURBOPROP = /^(AT4|AT7|DH8|SF34|SB20|Q[0-9]|J41|F50|C130)/;
const COMMUTER = /^(D228|DHC6|BN2|B190|C208|C212|PC12|BE20|BE9L|D328)/;
const HELI = /^(EC\d\d|AS3|AS5|AS6|H1[2-7]\d|H160|H175|H215|H225|S76|S92|UH|B06|B407|B412|B429|A109|A119|A139|A169|A189|AW|R22|R44|R66|BK17|EH10|NH90|MI8)/;
const MIL = /^(F16|F5|IDF|C130|P3|E2C|E2D|KC|C17|P8|MQ|RQ|E3|E7|F35|F15|F18)/;

export function categorize(type: string | null | undefined, adsbCategory?: string | null, military = false): AircraftCategory {
  const t = (type ?? '').toUpperCase();
  if (adsbCategory === 'A7' || HELI.test(t)) return 'helicopter';
  if (military || MIL.test(t)) return 'military';
  if (COMMUTER.test(t)) return 'commuter';
  if (TURBOPROP.test(t)) return 'turboprop';
  if (WIDE.test(t)) return 'widebody';
  if (NARROW.test(t)) return 'narrowbody';
  if (adsbCategory === 'A5' || adsbCategory === 'A4') return 'widebody';
  if (adsbCategory === 'A3') return 'narrowbody';
  if (adsbCategory === 'A1' || adsbCategory === 'A2') return 'commuter';
  return 'other';
}

// ---------------------------------------------------------------- FIDS status translation

const STATUS: [RegExp, string][] = [
  [/取消|CANCEL/i, 'Cancelled'],
  [/延誤|DELAY/i, 'Delayed'],
  [/最後登機|FINAL/i, 'Final Call'],
  [/登機|BOARD/i, 'Boarding'],
  [/已飛|出發|DEPART/i, 'Departed'],
  [/抵達|已到|到達|ARRIV|LANDED/i, 'Arrived'],
  [/時間更改|更改|CHANGE/i, 'Schedule Change'],
  [/提前|EARLY/i, 'Early'],
  [/準時|ON\s*TIME/i, 'On Time'],
  [/報到|CHECK/i, 'Check-in'],
];

export function translateStatus(remark: string | null | undefined): { zh: string | null; en: string | null } {
  if (!remark) return { zh: null, en: null };
  const zh = remark.replace(/[A-Za-z\s]+$/, '').trim() || remark.trim();
  for (const [re, en] of STATUS) if (re.test(remark)) return { zh, en };
  return { zh, en: remark };
}
