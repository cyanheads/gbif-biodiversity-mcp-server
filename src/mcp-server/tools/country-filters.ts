/**
 * @fileoverview Resolve GBIF country filters to the codes matched by search.
 */

import { z } from '@cyanheads/mcp-ts-core';

/** A numeric argument has no country interpretation, including via scalar repair. */
export const countryValue = z
  .preprocess((value: string, ctx) => {
    if (typeof value === 'string') return value;
    ctx.addIssue({ code: 'custom', message: 'Expected a country string.' });
    return z.NEVER;
  }, z.string())
  .meta({ type: 'string' });

/** Accepted vocabulary for country and publishingCountry filter descriptions. */
export const COUNTRY_FILTER_FORMS =
  'Accepts a GBIF alpha-2 or alpha-3 code, title or enum name in any letter case. Names ignore accents, spaces, underscores, hyphens, periods and apostrophes. GBIF receives the uppercase alpha-2 code.';

/** Resolve the supplied country fields and record which values were normalized. */
export function normalizeCountryFilters(
  input: { country?: string | string[] | undefined; publishingCountry?: string | undefined },
  fail: (message: string) => Error,
) {
  const notices: string[] = [];
  const resolve = (value: string, field: string): string => {
    const key = value.trim().toLowerCase();
    const code = CODES.get(key) ?? NAMES.get(foldName(key));
    if (!code) {
      throw fail(
        `${field} ${JSON.stringify(value)} does not name a GBIF country. Use an alpha-2 code such as RO, an alpha-3 code such as ROU, or a GBIF country name such as Romania. Omit the field to leave it unfiltered.`,
      );
    }
    if (code !== value) notices.push(`Normalized ${field} to ${code}.`);
    return code;
  };
  const { country, publishingCountry } = input;
  return {
    ...(country !== undefined && {
      country: Array.isArray(country)
        ? country.map((value, index) => resolve(value, `country[${index}]`))
        : resolve(country, 'country'),
    }),
    ...(publishingCountry !== undefined && {
      publishingCountry: resolve(publishingCountry, 'publishingCountry'),
    }),
    notices,
  };
}

/**
 * GBIF /v1/enumeration/country (2026-12-10), with AA, XZ, and ZZ from
 * gbif-api's Country.java. Columns are alpha-2, alpha-3, title, and enum name.
 * All 253 canonical codes are listed by /v1/enumeration/basic/Country.
 */
const COUNTRIES = [
  ['AA', 'AAA', 'user defined', 'USER_DEFINED'],
  ['AD', 'AND', 'Andorra', 'ANDORRA'],
  ['AE', 'ARE', 'United Arab Emirates', 'UNITED_ARAB_EMIRATES'],
  ['AF', 'AFG', 'Afghanistan', 'AFGHANISTAN'],
  ['AG', 'ATG', 'Antigua and Barbuda', 'ANTIGUA_BARBUDA'],
  ['AI', 'AIA', 'Anguilla', 'ANGUILLA'],
  ['AL', 'ALB', 'Albania', 'ALBANIA'],
  ['AM', 'ARM', 'Armenia', 'ARMENIA'],
  ['AO', 'AGO', 'Angola', 'ANGOLA'],
  ['AQ', 'ATA', 'Antarctica', 'ANTARCTICA'],
  ['AR', 'ARG', 'Argentina', 'ARGENTINA'],
  ['AS', 'ASM', 'American Samoa', 'AMERICAN_SAMOA'],
  ['AT', 'AUT', 'Austria', 'AUSTRIA'],
  ['AU', 'AUS', 'Australia', 'AUSTRALIA'],
  ['AW', 'ABW', 'Aruba', 'ARUBA'],
  ['AX', 'ALA', 'Åland Islands', 'ALAND_ISLANDS'],
  ['AZ', 'AZE', 'Azerbaijan', 'AZERBAIJAN'],
  ['BA', 'BIH', 'Bosnia and Herzegovina', 'BOSNIA_HERZEGOVINA'],
  ['BB', 'BRB', 'Barbados', 'BARBADOS'],
  ['BD', 'BGD', 'Bangladesh', 'BANGLADESH'],
  ['BE', 'BEL', 'Belgium', 'BELGIUM'],
  ['BF', 'BFA', 'Burkina Faso', 'BURKINA_FASO'],
  ['BG', 'BGR', 'Bulgaria', 'BULGARIA'],
  ['BH', 'BHR', 'Bahrain', 'BAHRAIN'],
  ['BI', 'BDI', 'Burundi', 'BURUNDI'],
  ['BJ', 'BEN', 'Benin', 'BENIN'],
  ['BL', 'BLM', 'Saint Barthélemy', 'SAINT_BARTHÉLEMY'],
  ['BM', 'BMU', 'Bermuda', 'BERMUDA'],
  ['BN', 'BRN', 'Brunei Darussalam', 'BRUNEI_DARUSSALAM'],
  ['BO', 'BOL', 'Bolivia (Plurinational State of)', 'BOLIVIA'],
  ['BQ', 'BES', 'Bonaire, Sint Eustatius and Saba', 'BONAIRE_SINT_EUSTATIUS_SABA'],
  ['BR', 'BRA', 'Brazil', 'BRAZIL'],
  ['BS', 'BHS', 'Bahamas', 'BAHAMAS'],
  ['BT', 'BTN', 'Bhutan', 'BHUTAN'],
  ['BV', 'BVT', 'Bouvet Island', 'BOUVET_ISLAND'],
  ['BW', 'BWA', 'Botswana', 'BOTSWANA'],
  ['BY', 'BLR', 'Belarus', 'BELARUS'],
  ['BZ', 'BLZ', 'Belize', 'BELIZE'],
  ['CA', 'CAN', 'Canada', 'CANADA'],
  ['CC', 'CCK', 'Cocos (Keeling) Islands', 'COCOS_ISLANDS'],
  ['CD', 'COD', 'Congo, Democratic Republic of the', 'CONGO_DEMOCRATIC_REPUBLIC'],
  ['CF', 'CAF', 'Central African Republic', 'CENTRAL_AFRICAN_REPUBLIC'],
  ['CG', 'COG', 'Congo', 'CONGO'],
  ['CH', 'CHE', 'Switzerland', 'SWITZERLAND'],
  ['CI', 'CIV', 'Côte d’Ivoire', 'CÔTE_DIVOIRE'],
  ['CK', 'COK', 'Cook Islands', 'COOK_ISLANDS'],
  ['CL', 'CHL', 'Chile', 'CHILE'],
  ['CM', 'CMR', 'Cameroon', 'CAMEROON'],
  ['CN', 'CHN', 'China', 'CHINA'],
  ['CO', 'COL', 'Colombia', 'COLOMBIA'],
  ['CR', 'CRI', 'Costa Rica', 'COSTA_RICA'],
  ['CU', 'CUB', 'Cuba', 'CUBA'],
  ['CV', 'CPV', 'Cabo Verde', 'CAPE_VERDE'],
  ['CW', 'CUW', 'Curaçao', 'CURAÇAO'],
  ['CX', 'CXR', 'Christmas Island', 'CHRISTMAS_ISLAND'],
  ['CY', 'CYP', 'Cyprus', 'CYPRUS'],
  ['CZ', 'CZE', 'Czechia', 'CZECH_REPUBLIC'],
  ['DE', 'DEU', 'Germany', 'GERMANY'],
  ['DJ', 'DJI', 'Djibouti', 'DJIBOUTI'],
  ['DK', 'DNK', 'Denmark', 'DENMARK'],
  ['DM', 'DMA', 'Dominica', 'DOMINICA'],
  ['DO', 'DOM', 'Dominican Republic', 'DOMINICAN_REPUBLIC'],
  ['DZ', 'DZA', 'Algeria', 'ALGERIA'],
  ['EC', 'ECU', 'Ecuador', 'ECUADOR'],
  ['EE', 'EST', 'Estonia', 'ESTONIA'],
  ['EG', 'EGY', 'Egypt', 'EGYPT'],
  ['EH', 'ESH', 'Western Sahara', 'WESTERN_SAHARA'],
  ['ER', 'ERI', 'Eritrea', 'ERITREA'],
  ['ES', 'ESP', 'Spain', 'SPAIN'],
  ['ET', 'ETH', 'Ethiopia', 'ETHIOPIA'],
  ['FI', 'FIN', 'Finland', 'FINLAND'],
  ['FJ', 'FJI', 'Fiji', 'FIJI'],
  ['FK', 'FLK', 'Falkland Islands (Malvinas)', 'FALKLAND_ISLANDS'],
  ['FM', 'FSM', 'Micronesia (Federated States of)', 'MICRONESIA'],
  ['FO', 'FRO', 'Faroe Islands', 'FAROE_ISLANDS'],
  ['FR', 'FRA', 'France', 'FRANCE'],
  ['GA', 'GAB', 'Gabon', 'GABON'],
  ['GB', 'GBR', 'United Kingdom of Great Britain and Northern Ireland', 'UNITED_KINGDOM'],
  ['GD', 'GRD', 'Grenada', 'GRENADA'],
  ['GE', 'GEO', 'Georgia', 'GEORGIA'],
  ['GF', 'GUF', 'French Guiana', 'FRENCH_GUIANA'],
  ['GG', 'GGY', 'Guernsey', 'GUERNSEY'],
  ['GH', 'GHA', 'Ghana', 'GHANA'],
  ['GI', 'GIB', 'Gibraltar', 'GIBRALTAR'],
  ['GL', 'GRL', 'Greenland', 'GREENLAND'],
  ['GM', 'GMB', 'Gambia', 'GAMBIA'],
  ['GN', 'GIN', 'Guinea', 'GUINEA'],
  ['GP', 'GLP', 'Guadeloupe', 'GUADELOUPE'],
  ['GQ', 'GNQ', 'Equatorial Guinea', 'EQUATORIAL_GUINEA'],
  ['GR', 'GRC', 'Greece', 'GREECE'],
  ['GS', 'SGS', 'South Georgia and the South Sandwich Islands', 'SOUTH_GEORGIA_SANDWICH_ISLANDS'],
  ['GT', 'GTM', 'Guatemala', 'GUATEMALA'],
  ['GU', 'GUM', 'Guam', 'GUAM'],
  ['GW', 'GNB', 'Guinea-Bissau', 'GUINEA_BISSAU'],
  ['GY', 'GUY', 'Guyana', 'GUYANA'],
  ['HK', 'HKG', 'Hong Kong', 'HONG_KONG'],
  ['HM', 'HMD', 'Heard Island and McDonald Islands', 'HEARD_MCDONALD_ISLANDS'],
  ['HN', 'HND', 'Honduras', 'HONDURAS'],
  ['HR', 'HRV', 'Croatia', 'CROATIA'],
  ['HT', 'HTI', 'Haiti', 'HAITI'],
  ['HU', 'HUN', 'Hungary', 'HUNGARY'],
  ['ID', 'IDN', 'Indonesia', 'INDONESIA'],
  ['IE', 'IRL', 'Ireland', 'IRELAND'],
  ['IL', 'ISR', 'Israel', 'ISRAEL'],
  ['IM', 'IMN', 'Isle of Man', 'ISLE_OF_MAN'],
  ['IN', 'IND', 'India', 'INDIA'],
  ['IO', 'IOT', 'British Indian Ocean Territory', 'BRITISH_INDIAN_OCEAN_TERRITORY'],
  ['IQ', 'IRQ', 'Iraq', 'IRAQ'],
  ['IR', 'IRN', 'Iran (Islamic Republic of)', 'IRAN'],
  ['IS', 'ISL', 'Iceland', 'ICELAND'],
  ['IT', 'ITA', 'Italy', 'ITALY'],
  ['JE', 'JEY', 'Jersey', 'JERSEY'],
  ['JM', 'JAM', 'Jamaica', 'JAMAICA'],
  ['JO', 'JOR', 'Jordan', 'JORDAN'],
  ['JP', 'JPN', 'Japan', 'JAPAN'],
  ['KE', 'KEN', 'Kenya', 'KENYA'],
  ['KG', 'KGZ', 'Kyrgyzstan', 'KYRGYZSTAN'],
  ['KH', 'KHM', 'Cambodia', 'CAMBODIA'],
  ['KI', 'KIR', 'Kiribati', 'KIRIBATI'],
  ['KM', 'COM', 'Comoros', 'COMOROS'],
  ['KN', 'KNA', 'Saint Kitts and Nevis', 'SAINT_KITTS_NEVIS'],
  ['KP', 'PRK', 'Korea (Democratic People’s Republic of)', 'KOREA_NORTH'],
  ['KR', 'KOR', 'Korea, Republic of', 'KOREA_SOUTH'],
  ['KW', 'KWT', 'Kuwait', 'KUWAIT'],
  ['KY', 'CYM', 'Cayman Islands', 'CAYMAN_ISLANDS'],
  ['KZ', 'KAZ', 'Kazakhstan', 'KAZAKHSTAN'],
  ['LA', 'LAO', 'Lao People’s Democratic Republic', 'LAO'],
  ['LB', 'LBN', 'Lebanon', 'LEBANON'],
  ['LC', 'LCA', 'Saint Lucia', 'SAINT_LUCIA'],
  ['LI', 'LIE', 'Liechtenstein', 'LIECHTENSTEIN'],
  ['LK', 'LKA', 'Sri Lanka', 'SRI_LANKA'],
  ['LR', 'LBR', 'Liberia', 'LIBERIA'],
  ['LS', 'LSO', 'Lesotho', 'LESOTHO'],
  ['LT', 'LTU', 'Lithuania', 'LITHUANIA'],
  ['LU', 'LUX', 'Luxembourg', 'LUXEMBOURG'],
  ['LV', 'LVA', 'Latvia', 'LATVIA'],
  ['LY', 'LBY', 'Libya', 'LIBYA'],
  ['MA', 'MAR', 'Morocco', 'MOROCCO'],
  ['MC', 'MCO', 'Monaco', 'MONACO'],
  ['MD', 'MDA', 'Moldova, Republic of', 'MOLDOVA'],
  ['ME', 'MNE', 'Montenegro', 'MONTENEGRO'],
  ['MF', 'MAF', 'Saint Martin (French part)', 'SAINT_MARTIN_FRENCH'],
  ['MG', 'MDG', 'Madagascar', 'MADAGASCAR'],
  ['MH', 'MHL', 'Marshall Islands', 'MARSHALL_ISLANDS'],
  ['MK', 'MKD', 'North Macedonia', 'MACEDONIA'],
  ['ML', 'MLI', 'Mali', 'MALI'],
  ['MM', 'MMR', 'Myanmar', 'MYANMAR'],
  ['MN', 'MNG', 'Mongolia', 'MONGOLIA'],
  ['MO', 'MAC', 'Macao', 'MACAO'],
  ['MP', 'MNP', 'Northern Mariana Islands', 'NORTHERN_MARIANA_ISLANDS'],
  ['MQ', 'MTQ', 'Martinique', 'MARTINIQUE'],
  ['MR', 'MRT', 'Mauritania', 'MAURITANIA'],
  ['MS', 'MSR', 'Montserrat', 'MONTSERRAT'],
  ['MT', 'MLT', 'Malta', 'MALTA'],
  ['MU', 'MUS', 'Mauritius', 'MAURITIUS'],
  ['MV', 'MDV', 'Maldives', 'MALDIVES'],
  ['MW', 'MWI', 'Malawi', 'MALAWI'],
  ['MX', 'MEX', 'Mexico', 'MEXICO'],
  ['MY', 'MYS', 'Malaysia', 'MALAYSIA'],
  ['MZ', 'MOZ', 'Mozambique', 'MOZAMBIQUE'],
  ['NA', 'NAM', 'Namibia', 'NAMIBIA'],
  ['NC', 'NCL', 'New Caledonia', 'NEW_CALEDONIA'],
  ['NE', 'NER', 'Niger', 'NIGER'],
  ['NF', 'NFK', 'Norfolk Island', 'NORFOLK_ISLAND'],
  ['NG', 'NGA', 'Nigeria', 'NIGERIA'],
  ['NI', 'NIC', 'Nicaragua', 'NICARAGUA'],
  ['NL', 'NLD', 'Netherlands', 'NETHERLANDS'],
  ['NO', 'NOR', 'Norway', 'NORWAY'],
  ['NP', 'NPL', 'Nepal', 'NEPAL'],
  ['NR', 'NRU', 'Nauru', 'NAURU'],
  ['NU', 'NIU', 'Niue', 'NIUE'],
  ['NZ', 'NZL', 'New Zealand', 'NEW_ZEALAND'],
  ['OM', 'OMN', 'Oman', 'OMAN'],
  ['PA', 'PAN', 'Panama', 'PANAMA'],
  ['PE', 'PER', 'Peru', 'PERU'],
  ['PF', 'PYF', 'French Polynesia', 'FRENCH_POLYNESIA'],
  ['PG', 'PNG', 'Papua New Guinea', 'PAPUA_NEW_GUINEA'],
  ['PH', 'PHL', 'Philippines', 'PHILIPPINES'],
  ['PK', 'PAK', 'Pakistan', 'PAKISTAN'],
  ['PL', 'POL', 'Poland', 'POLAND'],
  ['PM', 'SPM', 'Saint Pierre and Miquelon', 'SAINT_PIERRE_MIQUELON'],
  ['PN', 'PCN', 'Pitcairn', 'PITCAIRN'],
  ['PR', 'PRI', 'Puerto Rico', 'PUERTO_RICO'],
  ['PS', 'PSE', 'Palestine, State of', 'PALESTINIAN_TERRITORY'],
  ['PT', 'PRT', 'Portugal', 'PORTUGAL'],
  ['PW', 'PLW', 'Palau', 'PALAU'],
  ['PY', 'PRY', 'Paraguay', 'PARAGUAY'],
  ['QA', 'QAT', 'Qatar', 'QATAR'],
  ['RE', 'REU', 'Réunion', 'RÉUNION'],
  ['RO', 'ROU', 'Romania', 'ROMANIA'],
  ['RS', 'SRB', 'Serbia', 'SERBIA'],
  ['RU', 'RUS', 'Russian Federation', 'RUSSIAN_FEDERATION'],
  ['RW', 'RWA', 'Rwanda', 'RWANDA'],
  ['SA', 'SAU', 'Saudi Arabia', 'SAUDI_ARABIA'],
  ['SB', 'SLB', 'Solomon Islands', 'SOLOMON_ISLANDS'],
  ['SC', 'SYC', 'Seychelles', 'SEYCHELLES'],
  ['SD', 'SDN', 'Sudan', 'SUDAN'],
  ['SE', 'SWE', 'Sweden', 'SWEDEN'],
  ['SG', 'SGP', 'Singapore', 'SINGAPORE'],
  [
    'SH',
    'SHN',
    'Saint Helena, Ascension and Tristan da Cunha',
    'SAINT_HELENA_ASCENSION_TRISTAN_DA_CUNHA',
  ],
  ['SI', 'SVN', 'Slovenia', 'SLOVENIA'],
  ['SJ', 'SJM', 'Svalbard and Jan Mayen', 'SVALBARD_JAN_MAYEN'],
  ['SK', 'SVK', 'Slovakia', 'SLOVAKIA'],
  ['SL', 'SLE', 'Sierra Leone', 'SIERRA_LEONE'],
  ['SM', 'SMR', 'San Marino', 'SAN_MARINO'],
  ['SN', 'SEN', 'Senegal', 'SENEGAL'],
  ['SO', 'SOM', 'Somalia', 'SOMALIA'],
  ['SR', 'SUR', 'Suriname', 'SURINAME'],
  ['SS', 'SSD', 'South Sudan', 'SOUTH_SUDAN'],
  ['ST', 'STP', 'Sao Tome and Principe', 'SAO_TOME_PRINCIPE'],
  ['SV', 'SLV', 'El Salvador', 'EL_SALVADOR'],
  ['SX', 'SXM', 'Sint Maarten (Dutch part)', 'SINT_MAARTEN'],
  ['SY', 'SYR', 'Syrian Arab Republic', 'SYRIA'],
  ['SZ', 'SWZ', 'Eswatini', 'SWAZILAND'],
  ['TC', 'TCA', 'Turks and Caicos Islands', 'TURKS_CAICOS_ISLANDS'],
  ['TD', 'TCD', 'Chad', 'CHAD'],
  ['TF', 'ATF', 'French Southern Territories', 'FRENCH_SOUTHERN_TERRITORIES'],
  ['TG', 'TGO', 'Togo', 'TOGO'],
  ['TH', 'THA', 'Thailand', 'THAILAND'],
  ['TJ', 'TJK', 'Tajikistan', 'TAJIKISTAN'],
  ['TK', 'TKL', 'Tokelau', 'TOKELAU'],
  ['TL', 'TLS', 'Timor-Leste', 'TIMOR_LESTE'],
  ['TM', 'TKM', 'Turkmenistan', 'TURKMENISTAN'],
  ['TN', 'TUN', 'Tunisia', 'TUNISIA'],
  ['TO', 'TON', 'Tonga', 'TONGA'],
  ['TR', 'TUR', 'Türkiye', 'TURKEY'],
  ['TT', 'TTO', 'Trinidad and Tobago', 'TRINIDAD_TOBAGO'],
  ['TV', 'TUV', 'Tuvalu', 'TUVALU'],
  ['TW', 'TWN', 'Chinese Taipei', 'TAIWAN'],
  ['TZ', 'TZA', 'Tanzania, United Republic of', 'TANZANIA'],
  ['UA', 'UKR', 'Ukraine', 'UKRAINE'],
  ['UG', 'UGA', 'Uganda', 'UGANDA'],
  ['UM', 'UMI', 'United States Minor Outlying Islands', 'UNITED_STATES_OUTLYING_ISLANDS'],
  ['US', 'USA', 'United States of America', 'UNITED_STATES'],
  ['UY', 'URY', 'Uruguay', 'URUGUAY'],
  ['UZ', 'UZB', 'Uzbekistan', 'UZBEKISTAN'],
  ['VA', 'VAT', 'Holy See', 'VATICAN'],
  ['VC', 'VCT', 'Saint Vincent and the Grenadines', 'SAINT_VINCENT_GRENADINES'],
  ['VE', 'VEN', 'Venezuela (Bolivarian Republic of)', 'VENEZUELA'],
  ['VG', 'VGB', 'Virgin Islands (British)', 'VIRGIN_ISLANDS_BRITISH'],
  ['VI', 'VIR', 'Virgin Islands (U.S.)', 'VIRGIN_ISLANDS'],
  ['VN', 'VNM', 'Viet Nam', 'VIETNAM'],
  ['VU', 'VUT', 'Vanuatu', 'VANUATU'],
  ['WF', 'WLF', 'Wallis and Futuna', 'WALLIS_FUTUNA'],
  ['WS', 'WSM', 'Samoa', 'SAMOA'],
  ['XK', 'XKX', 'Kosovo', 'KOSOVO'],
  ['XZ', 'XZZ', 'international waters', 'INTERNATIONAL_WATERS'],
  ['YE', 'YEM', 'Yemen', 'YEMEN'],
  ['YT', 'MYT', 'Mayotte', 'MAYOTTE'],
  ['ZA', 'ZAF', 'South Africa', 'SOUTH_AFRICA'],
  ['ZM', 'ZMB', 'Zambia', 'ZAMBIA'],
  ['ZW', 'ZWE', 'Zimbabwe', 'ZIMBABWE'],
  ['ZZ', 'ZZZ', 'unknown or invalid', 'UNKNOWN'],
] satisfies [code: string, alpha3: string, title: string, enumName: string][];

/** Fold names separately so punctuation in a code such as U.S. cannot turn it into US. */
function foldName(name: string): string {
  return name
    .replace(/[\p{M}\s_.'‘’-]/gu, '')
    .normalize('NFD')
    .replace(/\p{M}/gu, '');
}

const CODES = new Map<string, string>();
const NAMES = new Map<string, string>();
for (const [code, alpha3, title, enumName] of COUNTRIES) {
  CODES.set(code.toLowerCase(), code);
  CODES.set(alpha3.toLowerCase(), code);
  for (const name of [title, enumName]) {
    const key = foldName(name.toLowerCase());
    const previous = NAMES.get(key);
    if (previous && previous !== code) throw new Error(`Conflicting GBIF country name ${name}`);
    NAMES.set(key, code);
  }
}
