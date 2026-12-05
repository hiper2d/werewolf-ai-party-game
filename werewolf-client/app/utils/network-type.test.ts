import {classifyNetworkOwner, ipIsShared, isIpv4, parseIp} from './network-type';
import {lookupNetwork} from './network-lookup';

describe('parseIp', () => {
    it('reads IPv4 as one number', () => {
        expect(parseIp('1.2.3.4')).toEqual({v4: 16909060});
        expect(parseIp('255.255.255.255')).toEqual({v4: 4294967295});
    });
    it('reads the first 64 bits of IPv6', () => {
        expect(parseIp('2001:db8:1:2:3:4:5:6')).toEqual({v6: BigInt('0x20010db800010002')});
        expect(parseIp('2001:db8::1')).toEqual({v6: BigInt('0x20010db800000000')});
        expect(parseIp('[2607:fb90::1]')).toEqual({v6: BigInt('0x2607fb9000000000')});
        expect(parseIp('fe80::1%en0')).toEqual({v6: BigInt('0xfe80000000000000')});
    });
    it('reads an IPv4 address written inside IPv6 as IPv4', () => {
        expect(parseIp('::ffff:1.2.3.4')).toEqual({v4: 16909060});
        expect(parseIp('::ffff:102:304')).toEqual({v4: 16909060});
        expect(isIpv4('::ffff:1.2.3.4')).toBe(true);
    });
    it('refuses what is not an address', () => {
        for (const bad of ['', 'localhost', '1.2.3', '1.2.3.256', '1.2.3.4.5', ':::', '1::2::3', 'g::1', '1:2:3:4:5:6:7', '1:2:3:4:5:6:7:8:9', undefined, null, 7]) {
            expect(parseIp(bad)).toBeNull();
        }
    });
});

describe('classifyNetworkOwner', () => {
    const listed = new Set([64500]);
    it('reads a carrier from its name', () => {
        expect(classifyNetworkOwner(21928, 'T-MOBILE-AS21928 - T-Mobile USA, Inc.', listed)).toBe('mobile');
        expect(classifyNetworkOwner(22394, 'CELLCO - Verizon Business', listed)).toBe('mobile');
        expect(classifyNetworkOwner(20057, 'ATT-MOBILITY-LLC-AS20057 - AT&T Enterprises, LLC', listed)).toBe('mobile');
    });
    it('reads a carrier named by hand', () => {
        expect(classifyNetworkOwner(55836, 'RELIANCEJIO-IN - Reliance Jio Infocomm Limited', listed)).toBe('mobile');
    });
    it('reads hosting from a list, from the extras and from its name', () => {
        expect(classifyNetworkOwner(64500, 'SOME-NET - Some Network', listed)).toBe('datacenter');
        expect(classifyNetworkOwner(13335, 'CLOUDFLARENET - Cloudflare, Inc.', listed)).toBe('datacenter');
        expect(classifyNetworkOwner(47583, 'AS-HOSTINGER Hostinger International Limited', new Set())).toBe('other');
        expect(classifyNetworkOwner(64501, 'ACME Hosting Ltd', listed)).toBe('datacenter');
    });
    it('takes a carrier\'s datacenter for a datacenter', () => {
        expect(classifyNetworkOwner(139080, 'CMNET-SCIDC-CN - The Internet Data Center of Sichuan Mobile Communication Company Limited', listed)).toBe('datacenter');
    });
    it('leaves a home provider and a mixed operator as other', () => {
        expect(classifyNetworkOwner(7922, 'COMCAST-7922 - Comcast Cable Communications, LLC', listed)).toBe('other');
        expect(classifyNetworkOwner(3209, 'VODANET Vodafone GmbH', listed)).toBe('other');
    });
});

describe('ipIsShared', () => {
    it('a datacenter address is shared, IPv4 and IPv6', () => {
        expect(ipIsShared('104.16.0.1', 'datacenter')).toBe(true);
        expect(ipIsShared('2606:4700::1', 'datacenter')).toBe(true);
    });
    it('a carrier\'s IPv4 address is shared, its IPv6 address is the phone\'s own', () => {
        expect(ipIsShared('172.56.1.1', 'mobile')).toBe(true);
        expect(ipIsShared('2607:fb90:1:2:3:4:5:6', 'mobile')).toBe(false);
    });
    it('any other address counts as before', () => {
        expect(ipIsShared('73.1.2.3', 'other')).toBe(false);
        expect(ipIsShared('73.1.2.3', undefined)).toBe(false);
        expect(ipIsShared(undefined, undefined)).toBe(false);
    });
});

describe('lookupNetwork (the shipped table)', () => {
    it('knows a cloud, a relay network and a carrier', () => {
        expect(lookupNetwork('1.1.1.1')).toEqual({type: 'datacenter', asn: 13335});
        expect(lookupNetwork('2606:4700:4700::1111')).toEqual({type: 'datacenter', asn: 13335});
        expect(lookupNetwork('172.56.10.10').type).toBe('mobile'); // T-Mobile USA
        expect(lookupNetwork('2607:fb90:1234::1').type).toBe('mobile');
    });
    it('answers other for a home provider and for what is not an address', () => {
        expect(lookupNetwork('73.162.10.10')).toEqual({type: 'other'}); // Comcast
        expect(lookupNetwork('127.0.0.1')).toEqual({type: 'other'});
        expect(lookupNetwork('::1')).toEqual({type: 'other'});
        expect(lookupNetwork('nonsense')).toEqual({type: 'other'});
        expect(lookupNetwork(undefined)).toEqual({type: 'other'});
    });
});
