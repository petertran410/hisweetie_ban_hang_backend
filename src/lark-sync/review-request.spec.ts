import {
  buildReviewCard,
  buildReviewReply,
  reviewCandidates,
} from './review-request';

describe('nhắc xem lại', () => {
  it('nội dung người gửi giữ nguyên văn, không thành tag / định dạng', () => {
    const content = 'Xem lại giá\n<at id=all></at> **gấp**';
    const { card, body } = buildReviewCard({
      head: ['**Mã phiếu:** SPM1'],
      authorName: 'CEO',
      content,
      summary: 'SPM1 — Siro',
      link: 'http://pos/x',
    });
    expect((card as any).elements[1].text).toEqual({
      tag: 'plain_text',
      content,
    });
    expect(body).toContain('CEO: Xem lại giá');
    const post = buildReviewReply({
      authorName: 'Anh A',
      authorRole: 'CEO',
      content: 'Dòng 1\nDòng 2',
      mentions: [{ name: 'B', openId: 'ou_b' }],
      link: 'http://pos/x',
    }).zh_cn;
    expect(post.content[0]).toEqual([
      { tag: 'at', user_id: 'ou_b', user_name: 'B' },
    ]);
    expect(post.content.slice(2, 4)).toEqual([
      [{ tag: 'text', text: 'Dòng 1' }],
      [{ tag: 'text', text: 'Dòng 2' }],
    ]);
  });

  it('chỉ tag được người xem được phiếu và đã gắn Lark', async () => {
    const u = (o: object) => ({
      name: 'x',
      larkUserId: 'ou',
      userRoles: [],
      userBranchRoles: [],
      userPermissions: [],
      branchPermissions: [],
      ...o,
    });
    const role = (n: number) => ({
      role: {
        name: 'r',
        rolePermissions: Array(n).fill({}),
        roleBranchPermissions: [],
      },
    });
    const findMany = jest
      .fn()
      .mockResolvedValue([
        u({ id: 1, userRoles: [role(1)] }),
        u({ id: 2, userRoles: [role(0)] }),
        u({ id: 3, userRoles: [role(1)], larkUserId: null }),
        u({ id: 4, userRoles: [role(1)], userPermissions: [{ type: 'deny' }] }),
      ]);
    const list = await reviewCandidates(
      { user: { findMany } } as any,
      'x:view',
    );
    expect(list.map((c) => c.blockedReason)).toEqual([
      null,
      'Thiếu quyền xem trang này',
      'Chưa gắn Lark',
      'Thiếu quyền xem trang này',
    ]);
  });
});
