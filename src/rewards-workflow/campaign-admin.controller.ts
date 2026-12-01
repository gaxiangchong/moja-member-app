import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Put,
  Query,
  UseGuards,
} from '@nestjs/common';
import { CurrentAdmin } from '../admin-auth/decorators/current-admin.decorator';
import { RequirePermissions } from '../admin-auth/decorators/require-permissions.decorator';
import { AdminAuthGuard } from '../admin-auth/guards/admin-auth.guard';
import { AdminPermissionsGuard } from '../admin-auth/guards/admin-permissions.guard';
import { P } from '../admin-auth/permissions';
import type { AdminAuthState } from '../admin-auth/types/admin-auth.types';
import { BirthdayGateService } from './birthday-gate.service';
import { CampaignAutomationService } from './campaign-automation.service';
import { CampaignBuilderService } from './campaign-builder.service';
import { CreateCampaignFromTemplateDto } from './dto/create-campaign-from-template.dto';
import { IssueVoucherToCustomerDto } from './dto/issue-voucher-to-customer.dto';
import { UpdateCampaignDto } from './dto/update-campaign.dto';
import { VoucherExpiryService } from './voucher-expiry.service';

@Controller('admin/campaigns')
@UseGuards(AdminAuthGuard, AdminPermissionsGuard)
export class CampaignAdminController {
  constructor(
    private readonly builder: CampaignBuilderService,
    private readonly automation: CampaignAutomationService,
    private readonly expiry: VoucherExpiryService,
    private readonly birthdayGate: BirthdayGateService,
  ) {}

  // Declared before ':campaignId' so the literal path wins over the param route.
  /** Days a member must have been signed up before a birthday voucher counts. */
  @Get('birthday-gate')
  @RequirePermissions(P.VOUCHER_READ)
  getBirthdayGate() {
    return this.birthdayGate.getSettings();
  }

  @Put('birthday-gate')
  @RequirePermissions(P.VOUCHER_UPDATE)
  setBirthdayGate(@Body() body: unknown) {
    return this.birthdayGate.setSettings(body);
  }

  @Get('templates')
  @RequirePermissions(P.VOUCHER_READ)
  getTemplates() {
    return this.builder.getTemplatePresets();
  }

  @Get()
  @RequirePermissions(P.VOUCHER_READ)
  listCampaigns() {
    return this.builder.getCampaignDashboard();
  }

  // Declared before ':campaignId' so the literal path wins over the param route.
  @Get('issued-vouchers')
  @RequirePermissions(P.VOUCHER_READ)
  listIssuedVouchers(
    @Query('search') search?: string,
    @Query('status') status?: string,
    @Query('campaignId') campaignId?: string,
    @Query('page') page?: string,
    @Query('pageSize') pageSize?: string,
  ) {
    return this.builder.listIssuedVouchers({
      search,
      status,
      campaignId,
      page: page ? Number(page) : undefined,
      pageSize: pageSize ? Number(pageSize) : undefined,
    });
  }

  @Get(':campaignId')
  @RequirePermissions(P.VOUCHER_READ)
  getCampaign(@Param('campaignId') campaignId: string) {
    return this.builder.getCampaignDetail(campaignId);
  }

  @Post()
  @RequirePermissions(P.VOUCHER_CREATE)
  createCampaign(
    @Body() dto: CreateCampaignFromTemplateDto,
    @CurrentAdmin() _auth: AdminAuthState,
  ) {
    return this.builder.createFromTemplate(dto);
  }

  @Patch(':campaignId')
  @RequirePermissions(P.VOUCHER_CREATE)
  updateCampaign(
    @Param('campaignId') campaignId: string,
    @Body() dto: UpdateCampaignDto,
    @CurrentAdmin() _auth: AdminAuthState,
  ) {
    return this.builder.updateCampaign(campaignId, dto);
  }

  /**
   * Runs the birthday, win-back and all-members sweeps right now instead of
   * waiting for the schedule. Safe to press repeatedly: nobody is ever issued
   * the same automatic voucher twice.
   */
  @Post('run-automation')
  @RequirePermissions(P.VOUCHER_CREATE)
  runAutomation(@CurrentAdmin() _auth: AdminAuthState) {
    return this.automation.runAllNow();
  }

  /**
   * Marks every voucher whose date has passed as EXPIRED, instead of waiting
   * for the nightly sweep. Safe to press repeatedly: it only ever moves a
   * voucher that has already run out, and never one held by a live checkout.
   */
  @Post('run-expiry')
  @RequirePermissions(P.VOUCHER_CREATE)
  runExpiry() {
    return this.expiry.runSweep();
  }

  @Post(':campaignId/issue/:customerId')
  @RequirePermissions(P.VOUCHER_CREATE)
  issueToCustomer(
    @Param('campaignId') campaignId: string,
    @Param('customerId') customerId: string,
    @Body() dto: IssueVoucherToCustomerDto,
    @CurrentAdmin() _auth: AdminAuthState,
  ) {
    return this.builder.issueVoucherToCustomer(
      customerId,
      campaignId,
      dto.expiresAt,
      dto.reason,
    );
  }

  @Post(':campaignId/bulk-issue')
  @RequirePermissions(P.VOUCHER_CREATE)
  bulkIssue(
    @Param('campaignId') campaignId: string,
    @Body() body: { customerIds: string[]; reason?: string },
    @CurrentAdmin() _auth: AdminAuthState,
  ) {
    return this.builder.bulkIssueToSegment(
      campaignId,
      body.customerIds,
      body.reason,
    );
  }

  @Post(':campaignId/issue-all')
  @RequirePermissions(P.VOUCHER_CREATE)
  issueAll(
    @Param('campaignId') campaignId: string,
    @Body() body: { reason?: string },
    @CurrentAdmin() _auth: AdminAuthState,
  ) {
    return this.builder.issueToAllActive(campaignId, body?.reason);
  }

  @Post('vouchers/:voucherId/revoke')
  @RequirePermissions(P.VOUCHER_CREATE)
  revokeVoucher(
    @Param('voucherId') voucherId: string,
    @Body() body: { reason?: string },
    @CurrentAdmin() _auth: AdminAuthState,
  ) {
    return this.builder.revokeVoucher(voucherId, body?.reason);
  }

  @Delete(':campaignId')
  @RequirePermissions(P.VOUCHER_CREATE)
  deleteCampaign(
    @Param('campaignId') campaignId: string,
    @CurrentAdmin() _auth: AdminAuthState,
    /** `?force=true` confirms removing unused vouchers from members' wallets. */
    @Query('force') force?: string,
  ) {
    return this.builder.deleteCampaign(campaignId, force === 'true');
  }
}
