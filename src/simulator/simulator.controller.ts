import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  NotFoundException,
  Param,
  ParseIntPipe,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { DefaultValuePipe } from '@nestjs/common';
import { SkipThrottle } from '@nestjs/throttler';
import { NotificationTapService } from '../notifications/notification-tap.service';
import { readSimulatorAsset } from './simulator-assets';
import {
  ClaimMemberDto,
  CreateGiftCodeDto,
  GiftVoucherDto,
  InStoreReceiptDto,
  SetOrderStatusDto,
} from './dto/simulator.dto';
import { SimulatorGuard } from './simulator.guard';
import { SimulatorService } from './simulator.service';

/**
 * The simulator console: a page at /sim plus the handful of calls it cannot
 * make as the member.
 *
 * Throttling is off throughout. The console fires bursts — place, pay, poll
 * the feed, advance the kitchen — and a rate limit here would only ever read
 * as a bug in the tool.
 */
@Controller('sim')
@UseGuards(SimulatorGuard)
@SkipThrottle()
export class SimulatorController {
  constructor(
    private readonly sim: SimulatorService,
    private readonly tap: NotificationTapService,
  ) {}

  @Get()
  @Header('Content-Type', 'text/html; charset=utf-8')
  @Header('Cache-Control', 'no-store')
  page(): string {
    return this.asset('index.html');
  }

  @Get('app.js')
  @Header('Content-Type', 'text/javascript; charset=utf-8')
  @Header('Cache-Control', 'no-store')
  script(): string {
    return this.asset('app.js');
  }

  @Get('styles.css')
  @Header('Content-Type', 'text/css; charset=utf-8')
  @Header('Cache-Control', 'no-store')
  styles(): string {
    return this.asset('styles.css');
  }

  private asset(name: string): string {
    const body = readSimulatorAsset(name);
    if (body === null) {
      throw new NotFoundException(
        `Simulator asset ${name} not found — run the API from the repository root.`,
      );
    }
    return body;
  }

  // --- State -----------------------------------------------------------------

  @Get('config')
  config() {
    return this.sim.describe();
  }

  @Get('notifications')
  notifications(
    @Query('since', new DefaultValuePipe(0), ParseIntPipe) since: number,
  ) {
    return { items: this.tap.list(since) };
  }

  @Delete('notifications')
  clearNotifications() {
    this.tap.clear();
    return { cleared: true };
  }

  // --- Members ---------------------------------------------------------------

  @Get('members')
  members() {
    return this.sim.listMembers();
  }

  @Post('members/claim')
  claim(@Body() dto: ClaimMemberDto) {
    return this.sim
      .claimMember(dto.customerId, dto.label ?? null)
      .then(() => ({ claimed: true }));
  }

  @Post('reset')
  reset() {
    return this.sim.reset();
  }

  // --- The shop's side -----------------------------------------------------

  @Get('queue')
  queue() {
    return this.sim.queue();
  }

  @Patch('orders/:id/status')
  setStatus(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: SetOrderStatusDto,
  ) {
    return this.sim.setOrderStatus(id, dto.status, dto.reason);
  }

  @Post('in-store-receipt')
  inStoreReceipt(@Body() dto: InStoreReceiptDto) {
    return this.sim.inStoreReceipt(dto);
  }

  // --- Fixtures ----------------------------------------------------------------

  @Get('rewards')
  rewards() {
    return this.sim.rewardFixtures();
  }

  @Post('seed/rewards')
  seedRewards() {
    return this.sim.seedRewards();
  }

  @Post('seed/gift-voucher')
  giftVoucher(@Body() dto: GiftVoucherDto) {
    return this.sim.giftVoucher(dto.customerId, dto.campaignId);
  }

  @Post('seed/gift-code')
  giftCode(@Body() dto: CreateGiftCodeDto) {
    return this.sim.createGiftCode(dto.amountSen);
  }
}
