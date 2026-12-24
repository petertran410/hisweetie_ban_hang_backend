import { createHmac } from 'crypto';
import { MisaSyncController } from './misa-sync.controller';

describe('MisaSyncController callback adapter', () => {
  const makeController = (env: Record<string, string> = {}) => {
    const voucherService = {
      handleMisaCallback: jest.fn().mockResolvedValue(undefined),
    };
    const transferVoucherService = {
      // orgRefId không thuộc phiếu chuyển hàng → controller xử lý như hóa đơn.
      handleMisaCallback: jest.fn().mockResolvedValue(false),
    };
    const receiptService = {
      handleCallback: jest.fn().mockResolvedValue(true),
      handleDictionaryCallback: jest.fn().mockResolvedValue(undefined),
    };
    const config = {
      get: jest.fn(
        (key: string) =>
          ({
            MISA_CLIENT_ID: 'client-id',
            MISA_CALLBACK_SIGNATURE: 'off',
            ...env,
          })[key],
      ),
    };

    return {
      controller: new MisaSyncController(
        voucherService as any,
        {} as any,
        {} as any,
        receiptService as any,
        config as any,
        transferVoucherService as any,
      ),
      voucherService,
      receiptService,
      transferVoucherService,
    };
  };

  it('parses the OpenAPI callback data JSON string and maps success=true', async () => {
    const { controller, voucherService } = makeController();

    await expect(
      controller.handleCallback({
        success: true,
        app_id: 'app-id',
        error_message: '',
        signature: 'signature',
        data_type: 1,
        org_company_code: 'company-code',
        data: JSON.stringify([
          {
            org_refid: 'org-refid',
            success: true,
            session_id: 'session-id',
            voucher_type: 13,
          },
        ]),
      }),
    ).resolves.toEqual({ Success: true, ErrorMessage: '' });

    expect(voucherService.handleMisaCallback).toHaveBeenCalledWith(
      'org-refid',
      'success',
      undefined,
      undefined,
      undefined,
      '',
    );
  });

  it('maps success=false and item errors to the failed callback state', async () => {
    const { controller, voucherService } = makeController();

    await controller.handleCallback({
      success: true,
      data: JSON.stringify([
        {
          org_refid: 'org-refid',
          success: false,
          error_message: 'Invalid voucher',
        },
      ]),
    });

    expect(voucherService.handleMisaCallback).toHaveBeenCalledWith(
      'org-refid',
      'failed',
      undefined,
      undefined,
      undefined,
      'Invalid voucher',
    );
  });

  it('routes a transfer orgRefId to the transfer service only', async () => {
    const { controller, voucherService, transferVoucherService } =
      makeController();
    transferVoucherService.handleMisaCallback.mockResolvedValue(true);

    await controller.handleCallback({
      success: true,
      data: JSON.stringify([
        { org_refid: 'transfer-refid', success: true, voucher_no: 'CK001' },
      ]),
    });

    expect(transferVoucherService.handleMisaCallback).toHaveBeenCalledWith(
      'transfer-refid',
      'success',
      'CK001',
      undefined,
      undefined,
    );
    expect(voucherService.handleMisaCallback).not.toHaveBeenCalled();
  });

  it('returns an invalid format response for malformed callback data', async () => {
    const { controller, voucherService } = makeController();

    await expect(
      controller.handleCallback({
        success: true,
        data: '{invalid-json',
      }),
    ).resolves.toEqual({
      Success: false,
      ErrorCode: 'InvalidParam',
      ErrorMessage: 'Invalid data format',
    });

    expect(voucherService.handleMisaCallback).not.toHaveBeenCalled();
  });

  it('routes voucher_type 1 (Thu tiền gửi) to the receipt service', async () => {
    const { controller, voucherService, receiptService } = makeController();

    await controller.handleCallback({
      data: JSON.stringify([
        {
          org_refid: 'receipt-ref',
          success: false,
          error_code: 'InvalidParam',
          error_message: 'Thiếu đối tượng',
          voucher_type: 1,
        },
      ]),
    });

    expect(receiptService.handleCallback).toHaveBeenCalledWith(
      'receipt-ref',
      false,
      'InvalidParam',
      'Thiếu đối tượng',
    );
    expect(voucherService.handleMisaCallback).not.toHaveBeenCalled();
  });

  it('routes data_type 7 (danh mục) to the dictionary callback', async () => {
    const { controller, receiptService } = makeController();

    await controller.handleCallback({
      data_type: 7,
      data: JSON.stringify([{ org_refid: 'obj-id', success: true }]),
    });

    expect(receiptService.handleDictionaryCallback).toHaveBeenCalledWith(
      'obj-id',
      true,
      undefined,
    );
  });

  describe('signature (HMAC-SHA256(data, ClientID), hex lowercase)', () => {
    const data = JSON.stringify([{ org_refid: 'org-refid', success: true }]);
    const signature = createHmac('sha256', 'client-id')
      .update(data)
      .digest('hex');

    it('accepts a valid signature in enforce mode', async () => {
      const { controller, voucherService } = makeController({
        MISA_CALLBACK_SIGNATURE: 'enforce',
      });
      await expect(
        controller.handleCallback({ data, signature }),
      ).resolves.toEqual({
        Success: true,
        ErrorMessage: '',
      });
      expect(voucherService.handleMisaCallback).toHaveBeenCalled();
    });

    it('rejects a wrong signature in enforce mode without touching data', async () => {
      const { controller, voucherService } = makeController({
        MISA_CALLBACK_SIGNATURE: 'enforce',
      });
      await expect(
        controller.handleCallback({ data, signature: 'deadbeef' }),
      ).resolves.toEqual({
        Success: false,
        ErrorCode: 'InvalidParam',
        ErrorMessage: 'Signature invalid',
      });
      expect(voucherService.handleMisaCallback).not.toHaveBeenCalled();
    });

    it('enforces by default when the env is not set', async () => {
      const { controller, voucherService } = makeController({
        MISA_CALLBACK_SIGNATURE: '',
      });
      const res = await controller.handleCallback({ data });
      expect(res.Success).toBe(false);
      expect(voucherService.handleMisaCallback).not.toHaveBeenCalled();
    });

    it('nhận chữ ký của ứng dụng riêng bên Misa 2, chỉ khi Misa 2 đã cấu hình', async () => {
      const signature2 = createHmac('sha256', 'client-id-2')
        .update(data)
        .digest('hex');
      const env = {
        MISA_CALLBACK_SIGNATURE: 'enforce',
        MISA2_CLIENT_ID: 'client-id-2',
        MISA2_ACCESS_CODE: 'code-2',
        MISA2_BRANCH_ID: 'branch-2',
      };
      const both = makeController(env).controller;
      for (const s of [signature, signature2]) {
        const res = await both.handleCallback({ data, signature: s });
        expect(res.Success).toBe(true);
      }

      const { controller, voucherService } = makeController({
        ...env,
        MISA2_ACCESS_CODE: '',
      });
      const res = await controller.handleCallback({
        data,
        signature: signature2,
      });
      expect(res.Success).toBe(false);
      expect(voucherService.handleMisaCallback).not.toHaveBeenCalled();
    });

    it('only logs a wrong signature in log mode', async () => {
      const { controller, voucherService } = makeController({
        MISA_CALLBACK_SIGNATURE: 'log',
      });
      await expect(
        controller.handleCallback({ data, signature: 'deadbeef' }),
      ).resolves.toEqual({ Success: true, ErrorMessage: '' });
      expect(voucherService.handleMisaCallback).toHaveBeenCalled();
    });
  });
});
