import { decodePolyline } from '../geo';
import {
  chunkRoute,
  encodePolyline,
  TrackAsiaRoutingClient,
  TrackAsiaRoutingError,
  trackasiaKey,
} from './trackasia-routing.client';

const P = [
  { lat: 10.77127, lng: 106.62283 },
  { lat: 10.7769, lng: 106.7009 },
  { lat: 10.8, lng: 106.65 },
];

const json = (
  body: unknown,
  status = 200,
  headers: Record<string, string> = {},
) =>
  ({
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers(headers),
    json: async () => body,
  }) as unknown as Response;

describe('TrackAsiaRoutingClient', () => {
  const env = { ...process.env };
  let fetchMock: jest.SpyInstance;
  let client: TrackAsiaRoutingClient;

  beforeEach(() => {
    process.env.TRACKASIA_API_KEY = 'server-key';
    process.env.NEXT_PUBLIC_TRACKASIA_API_KEY = 'web-key';
    fetchMock = jest.spyOn(global, 'fetch');
    client = new TrackAsiaRoutingClient();
    client.sleep = jest.fn().mockResolvedValue(undefined);
    jest
      .spyOn((client as any).logger, 'warn')
      .mockImplementation(() => undefined);
  });
  afterEach(() => {
    process.env = { ...env };
    jest.restoreAllMocks();
  });

  it('key: TRACKASIA_API_KEY → NEXT_PUBLIC_…; không bao giờ public_key', async () => {
    expect(trackasiaKey()).toBe('server-key');
    delete process.env.TRACKASIA_API_KEY;
    expect(trackasiaKey()).toBe('web-key');
    process.env.NEXT_PUBLIC_TRACKASIA_API_KEY = 'public_key';
    expect(trackasiaKey()).toBeNull();
    await expect(client.matrix('car', P)).rejects.toMatchObject({
      code: 'NO_KEY',
    });
    await expect(client.directions('car', P)).rejects.toBeInstanceOf(
      TrackAsiaRoutingError,
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('Distance Matrix: URL lng,lat + annotations, sources/destinations 1×k; parse', async () => {
    fetchMock.mockResolvedValue(
      json({
        code: 'Ok',
        durations: [[120.5, 300]],
        distances: [[1000, 2500]],
      }),
    );
    const m = await client.matrix('moto', P, {
      sources: [0],
      destinations: [1, 2],
    });
    const url = String(fetchMock.mock.calls[0][0]);
    expect(url).toBe(
      'https://maps.track-asia.com/distance-matrix/v1/moto/106.622830,10.771270;106.700900,10.776900;106.650000,10.800000' +
        '?annotations=duration,distance&sources=0&destinations=1;2&key=server-key',
    );
    expect(m).toEqual({ durations: [[120.5, 300]], distances: [[1000, 2500]] });
  });

  it('Distance Matrix: cặp null → ước lượng đường chim bay; code lỗi → TrackAsiaRoutingError', async () => {
    fetchMock.mockResolvedValueOnce(
      json({
        code: 'Ok',
        durations: [
          [0, null],
          [100, 0],
        ],
        distances: [
          [0, null],
          [900, 0],
        ],
      }),
    );
    const m = await client.matrix('car', P.slice(0, 2));
    expect(m.durations[0][1]).toBeGreaterThan(0);
    expect(m.distances[0][1]).toBeGreaterThan(8000);
    fetchMock.mockResolvedValueOnce(
      json({ code: 'InvalidQuery', message: 'bad' }, 400),
    );
    await expect(client.matrix('car', P)).rejects.toThrow('InvalidQuery');
  });

  it('Directions v2: URL origin/destination/waypoints lat,lng + mode; parse polyline + legs', async () => {
    fetchMock.mockResolvedValue(
      json({
        status: 'OK',
        routes: [
          {
            overview_polyline: { points: 'abc' },
            legs: [
              { distance: { value: 9000 }, duration: { value: 900 } },
              { distance: { value: 4000 }, duration: { value: 500 } },
            ],
          },
        ],
      }),
    );
    const r = await client.directions('truck', P);
    const url = new URL(String(fetchMock.mock.calls[0][0]));
    expect(url.origin + url.pathname).toBe(
      'https://maps.track-asia.com/route/v2/directions/json',
    );
    expect(url.searchParams.get('origin')).toBe('10.771270,106.622830');
    expect(url.searchParams.get('destination')).toBe('10.800000,106.650000');
    expect(url.searchParams.get('waypoints')).toBe('10.776900,106.700900');
    expect(url.searchParams.get('mode')).toBe('truck');
    expect(url.searchParams.get('key')).toBe('server-key');
    expect(r).toEqual({
      polyline: 'abc',
      legs: [
        { distanceM: 9000, durationS: 900 },
        { distanceM: 4000, durationS: 500 },
      ],
    });
  });

  it('Directions: profile moto → mode motorcycling, car → driving', async () => {
    const ok = json({
      status: 'OK',
      routes: [
        {
          overview_polyline: { points: '' },
          legs: [{ distance: { value: 1 }, duration: { value: 1 } }],
        },
      ],
    });
    fetchMock.mockResolvedValue(ok);
    await client.directions('moto', P.slice(0, 2));
    await client.directions('car', P.slice(0, 2));
    const modes = fetchMock.mock.calls.map((c) =>
      new URL(String(c[0])).searchParams.get('mode'),
    );
    expect(modes).toEqual(['motorcycling', 'driving']);
  });

  it('Directions quá 20 waypoints → chia đoạn, ghép legs + polyline', async () => {
    const pts = Array.from({ length: 30 }, (_, i) => ({
      lat: 10.7 + i * 0.001,
      lng: 106.6 + i * 0.001,
    }));
    fetchMock.mockImplementation(async (input: string) => {
      const q = new URL(input).searchParams;
      const wp = q.get('waypoints')?.split('|') ?? [];
      const ll = (s: string) => {
        const [lat, lng] = s.split(',').map(Number);
        return { lat, lng };
      };
      const line = [
        ll(q.get('origin')!),
        ...wp.map(ll),
        ll(q.get('destination')!),
      ];
      return json({
        status: 'OK',
        routes: [
          {
            overview_polyline: { points: encodePolyline(line) },
            legs: line.slice(1).map(() => ({
              distance: { value: 100 },
              duration: { value: 10 },
            })),
          },
        ],
      });
    });
    const r = await client.directions('car', pts);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(r.legs).toHaveLength(29);
    const line = decodePolyline(r.polyline);
    expect(line).toHaveLength(30);
    expect(line[29].lat).toBeCloseTo(pts[29].lat, 5);
  });

  it('MAX_WAYPOINTS_EXCEEDED → chia nhỏ hơn và thử lại', async () => {
    fetchMock.mockImplementation(async (input: string) => {
      const wp = new URL(input).searchParams.get('waypoints')?.split('|') ?? [];
      if (wp.length > 10) return json({ status: 'MAX_WAYPOINTS_EXCEEDED' });
      return json({
        status: 'OK',
        routes: [
          {
            overview_polyline: { points: encodePolyline([P[0], P[1]]) },
            legs: Array.from({ length: wp.length + 1 }, () => ({
              distance: { value: 1 },
              duration: { value: 1 },
            })),
          },
        ],
      });
    });
    const pts = Array.from({ length: 22 }, (_, i) => ({
      lat: 10.7 + i * 0.001,
      lng: 106.6,
    }));
    const r = await client.directions('car', pts);
    expect(r.legs).toHaveLength(21);
  });

  it('429 / 5xx → thử lại (Retry-After), hết lượt → lỗi không chứa key', async () => {
    fetchMock
      .mockResolvedValueOnce(json({}, 429, { 'retry-after': '1' }))
      .mockResolvedValueOnce(
        json({
          code: 'Ok',
          durations: [
            [0, 1],
            [1, 0],
          ],
          distances: [
            [0, 1],
            [1, 0],
          ],
        }),
      );
    await client.matrix('car', P.slice(0, 2));
    expect(client.sleep).toHaveBeenCalledWith(1000);

    fetchMock.mockReset();
    fetchMock.mockResolvedValue(json({}, 503));
    const err = await client.matrix('car', P.slice(0, 2)).catch((e) => e);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(err).toBeInstanceOf(TrackAsiaRoutingError);
    expect(String(err.message)).not.toContain('server-key');
    expect(String(err.message)).not.toContain('track-asia.com');
  });

  it('chunkRoute: đoạn sau bắt đầu ở điểm cuối đoạn trước', () => {
    const c = chunkRoute([1, 2, 3, 4, 5, 6, 7], 2);
    expect(c).toEqual([
      [1, 2, 3, 4],
      [4, 5, 6, 7],
    ]);
    expect(chunkRoute([1, 2, 3], 2)).toEqual([[1, 2, 3]]);
  });

  it('encodePolyline ngược với decodePolyline', () => {
    const line = [
      { lat: 38.5, lng: -120.2 },
      { lat: 40.7, lng: -120.95 },
      { lat: 43.252, lng: -126.453 },
    ];
    expect(encodePolyline(line)).toBe('_p~iF~ps|U_ulLnnqC_mqNvxq`@');
    expect(decodePolyline(encodePolyline(line))).toEqual(line);
  });

  describe('vrpOrder', () => {
    const m = {
      durations: [
        [0, 600.4, 700],
        [600, 0, 300],
        [700, 300, 0],
      ],
      distances: [
        [0, 5000, 6000],
        [5000, 0, 2000],
        [6000, 2000, 0],
      ],
    };

    it('POST ma trận (làm tròn) + 1 xe xuất / về kho; trả thứ tự job', async () => {
      fetchMock.mockResolvedValue(
        json({
          code: 0,
          unassigned: [],
          routes: [
            {
              steps: [
                { type: 'start' },
                { type: 'job', id: 2 },
                { type: 'job', id: 1 },
                { type: 'end' },
              ],
            },
          ],
        }),
      );
      await expect(client.vrpOrder('truck', m, [600, 900])).resolves.toEqual([
        2, 1,
      ]);
      const [url, init] = fetchMock.mock.calls[0];
      expect(String(url)).toBe(
        'https://maps.track-asia.com/api/v1/vrp?key=server-key',
      );
      expect(init.method).toBe('POST');
      const body = JSON.parse(init.body);
      expect(body.jobs).toEqual([
        { id: 1, location_index: 1, service: 600 },
        { id: 2, location_index: 2, service: 900 },
      ]);
      expect(body.vehicles).toEqual([
        { id: 1, profile: 'truck', start_index: 0, end_index: 0 },
      ]);
      expect(body.matrices.truck.durations[0][1]).toBe(600);
    });

    it('code ≠ 0 hoặc bỏ sót điểm → TrackAsiaRoutingError', async () => {
      fetchMock.mockResolvedValueOnce(json({ code: 2, error: 'bad input' }));
      await expect(client.vrpOrder('car', m, [600, 600])).rejects.toMatchObject(
        { code: 'VRP_2' },
      );
      fetchMock.mockResolvedValueOnce(
        json({
          code: 0,
          unassigned: [{ id: 2 }],
          routes: [{ steps: [{ type: 'job', id: 1 }] }],
        }),
      );
      await expect(client.vrpOrder('car', m, [600, 600])).rejects.toMatchObject(
        { code: 'VRP_INCOMPLETE' },
      );
    });
  });
});
